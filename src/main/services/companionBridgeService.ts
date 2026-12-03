import crypto from 'crypto';
import electron from 'electron';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import qrcode from 'qrcode';
import { COMPANION_CONFIG, isCompanionConfigured } from '../../shared/companionConfig';
import {
  COMMAND_TTL_MS,
  COMPANION_PROTOCOL_VERSION,
  HEARTBEAT_INTERVAL_MS,
  MAX_ACK_LEADS,
  MAX_DIRECT_IMAGE_BYTES,
  PAIRING_ACK_GRACE_MS,
  PAIRING_TTL_MS,
  generatePairingCode,
  type CampaignDraftState,
  type CampaignMediaMeta,
  type CompanionCommandAck,
  type CompanionCommandWire,
  type CompanionDraftMeta,
  type CompanionLiveState,
  type CompanionPairingState,
  type RemoteLeadExtractAckData,
  type SelfMediaCandidate
} from '../../shared/companionProtocol';
import type { ExtractedLead, LeadExtractionFilter, LeadSyncStatus } from '../../shared/leadTypes';
import type { BulkLiveSnapshot } from '../bulkSender';
import type { CampaignDraftStore } from './campaignDraftStore';
import { ImageVariantProcessor } from './imageProcessor';
import type { CapturedSelfMedia } from '../transport/EmbeddedEvolutionService';

interface PersistedCompanionState {
  pcUid?: string;
  refreshTokenEnc?: string;
  refreshTokenPlain?: string;
  pairedPhoneUid?: string | null;
  pairedDeviceLabel?: string | null;
  pairedAt?: string | null;
}

interface PendingSelfMediaCache {
  candidate: SelfMediaCandidate;
  localPath: string;
  ext: string;
  createdAt: number;
}

interface CachedLeadExtraction {
  leads: ExtractedLead[];
  createdAt: number;
}

export interface CompanionBridgeDeps {
  storageDir: string;
  draftStore: CampaignDraftStore;
  getWhatsAppStatus: () => { status: 'DISCONNECTED' | 'CONNECTING' | 'READY'; phone?: string };
  getBulkSnapshot: () => BulkLiveSnapshot;
  getLeadSyncStatus: () => LeadSyncStatus;
  startCampaignFromDraft: () => Promise<{ ok: boolean; error?: string }>;
  pauseCampaign: () => { ok: boolean; error?: string };
  resumeCampaign: () => { ok: boolean; error?: string };
  stopCampaign: () => { ok: boolean; error?: string };
  captureSelfMedia: (sinceMs: number, waitMs?: number) => Promise<CapturedSelfMedia | null>;
  extractLeads: (filter: LeadExtractionFilter) => Promise<{
    ok: boolean;
    error?: string;
    leads: ExtractedLead[];
    totalFound: number;
    phoneCount: number;
    lidOnlyCount: number;
    excludedSavedCount: number;
    excludedBlacklistedCount: number;
  }>;
  onPairingStatusChange?: (status: CompanionPairingState) => void;
}

const TOKEN_REFRESH_INTERVAL_MS = 50 * 60 * 1000;
const SSE_WATCHDOG_MS = 55_000;
const MAX_PROCESSED_CMD_IDS = 200;

export class CompanionBridgeService {
  private deps: CompanionBridgeDeps;
  private stateFilePath: string;
  private remoteMediaDir: string;
  private imageProcessor = new ImageVariantProcessor();

  private pcUid: string | null = null;
  private idToken: string | null = null;
  private refreshToken: string | null = null;
  private tokenExpiresAt = 0;

  private pairedPhoneUid: string | null = null;
  private pairedDeviceLabel: string | null = null;
  private pairedAt: string | null = null;

  private activePairingCode: string | null = null;
  private activePairingExpiresAt: number | null = null;
  private activePairingQrDataUrl: string | null = null;

  private running = false;
  private connected = false;
  private tokenTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private pairingExpiryTimer: NodeJS.Timeout | null = null;
  private livePushTimer: NodeJS.Timeout | null = null;
  private commandsSseAbort: AbortController | null = null;
  private pairingSseAbort: AbortController | null = null;
  private commandsReconnectTimer: NodeJS.Timeout | null = null;

  private processedCommandIds: string[] = [];
  private pendingSelfMedia = new Map<string, PendingSelfMediaCache>();
  private cachedExtractions = new Map<string, CachedLeadExtraction>();

  constructor(deps: CompanionBridgeDeps) {
    this.deps = deps;
    this.stateFilePath = path.join(deps.storageDir, 'companion_state.json');
    this.remoteMediaDir = path.join(deps.storageDir, 'remote_media');
  }

  public getPairingStatus(): CompanionPairingState {
    return {
      configured: isCompanionConfigured(),
      paired: Boolean(this.pairedPhoneUid),
      pairedPhoneUid: this.pairedPhoneUid || undefined,
      pairedDeviceLabel: this.pairedDeviceLabel || undefined,
      pairedAt: this.pairedAt || undefined,
      activeCode: this.activePairingCode || undefined,
      activeCodeExpiresAt: this.activePairingExpiresAt || undefined,
      qrDataUrl: this.activePairingQrDataUrl || undefined,
      pwaUrl: COMPANION_CONFIG.pwaUrl || '',
      bridgeConnected: this.connected
    };
  }

  private emitPairingStatus() {
    this.deps.onPairingStatusChange?.(this.getPairingStatus());
  }

  private encryptSecret(secret: string): { enc?: string; plain?: string } {
    try {
      if (electron?.safeStorage?.isEncryptionAvailable()) {
        return { enc: electron.safeStorage.encryptString(secret).toString('base64') };
      }
    } catch {
      // fallback to plain
    }
    return { plain: secret };
  }

  private decryptSecret(state: PersistedCompanionState): string | null {
    if (state.refreshTokenEnc) {
      try {
        if (electron?.safeStorage?.isEncryptionAvailable()) {
          return electron.safeStorage.decryptString(Buffer.from(state.refreshTokenEnc, 'base64'));
        }
      } catch {
        // ignore decrypt error
      }
    }
    return state.refreshTokenPlain || null;
  }

  private async loadState(): Promise<void> {
    try {
      const raw = await fs.readFile(this.stateFilePath, 'utf-8');
      const parsed = JSON.parse(raw) as PersistedCompanionState;
      this.pcUid = parsed.pcUid || null;
      this.refreshToken = this.decryptSecret(parsed);
      this.pairedPhoneUid = parsed.pairedPhoneUid || null;
      this.pairedDeviceLabel = parsed.pairedDeviceLabel || null;
      this.pairedAt = typeof parsed.pairedAt === 'string' ? parsed.pairedAt : null;
    } catch {
      // first run
    }
  }

  private async saveState(): Promise<void> {
    await fs.mkdir(this.deps.storageDir, { recursive: true });
    const secret = this.refreshToken ? this.encryptSecret(this.refreshToken) : {};
    const payload: PersistedCompanionState = {
      pcUid: this.pcUid || undefined,
      refreshTokenEnc: secret.enc,
      refreshTokenPlain: secret.plain,
      pairedPhoneUid: this.pairedPhoneUid,
      pairedDeviceLabel: this.pairedDeviceLabel,
      pairedAt: this.pairedAt
    };
    const tmpPath = `${this.stateFilePath}.${process.pid}.tmp`;
    await fs.writeFile(tmpPath, JSON.stringify(payload, null, 2), 'utf-8');
    await fs.rename(tmpPath, this.stateFilePath).catch(async () => {
      await fs.writeFile(this.stateFilePath, JSON.stringify(payload, null, 2), 'utf-8');
      await fs.rm(tmpPath, { force: true }).catch(() => {});
    });
  }

  public async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    await this.loadState();
    this.emitPairingStatus();

    if (!isCompanionConfigured()) {
      return;
    }

    // Regla Spark: 0 conexiones abiertas si no hay celular vinculado
    if (this.pairedPhoneUid) {
      void this.connectPairedSession();
    }
  }

  public async stop(): Promise<void> {
    this.running = false;
    this.clearTimers();
    this.abortSseStreams();
    if (this.pairedPhoneUid && this.pcUid && this.idToken) {
      await this.setOnline(false).catch(() => {});
    }
    this.connected = false;
    this.emitPairingStatus();
  }

  public async handleSystemSuspend(): Promise<void> {
    this.clearTimers();
    this.abortSseStreams();
    if (this.pairedPhoneUid && this.pcUid && this.idToken) {
      await this.setOnline(false).catch(() => {});
    }
    this.connected = false;
    this.emitPairingStatus();
  }

  public async handleSystemResume(): Promise<void> {
    if (!this.running || !isCompanionConfigured()) return;
    if (this.pairedPhoneUid) {
      await this.connectPairedSession();
    }
  }

  private clearTimers() {
    if (this.tokenTimer) {
      clearInterval(this.tokenTimer);
      this.tokenTimer = null;
    }
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.pairingExpiryTimer) {
      clearTimeout(this.pairingExpiryTimer);
      this.pairingExpiryTimer = null;
    }
    if (this.livePushTimer) {
      clearTimeout(this.livePushTimer);
      this.livePushTimer = null;
    }
    if (this.commandsReconnectTimer) {
      clearTimeout(this.commandsReconnectTimer);
      this.commandsReconnectTimer = null;
    }
  }

  private abortSseStreams() {
    if (this.commandsSseAbort) {
      this.commandsSseAbort.abort();
      this.commandsSseAbort = null;
    }
    if (this.pairingSseAbort) {
      this.pairingSseAbort.abort();
      this.pairingSseAbort = null;
    }
  }

  private async ensureAuth(forceRefresh = false): Promise<string> {
    if (!isCompanionConfigured()) {
      throw new Error('Firebase Companion no está configurado todavía.');
    }
    const now = Date.now();
    if (!forceRefresh && this.idToken && this.pcUid && now < this.tokenExpiresAt - 120_000) {
      return this.idToken;
    }

    if (this.refreshToken) {
      try {
        const res = await fetch(
          `https://securetoken.googleapis.com/v1/token?key=${encodeURIComponent(COMPANION_CONFIG.apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(this.refreshToken)}`
          }
        );
        if (res.ok) {
          const data = (await res.json()) as {
            id_token: string;
            refresh_token: string;
            user_id: string;
            expires_in: string;
          };
          this.idToken = data.id_token;
          this.refreshToken = data.refresh_token;
          this.pcUid = data.user_id;
          this.tokenExpiresAt = Date.now() + Number(data.expires_in || 3600) * 1000;
          await this.saveState();
          return this.idToken;
        }
      } catch {
        // fall through to signUp if refresh token invalid
      }
    }

    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=${encodeURIComponent(COMPANION_CONFIG.apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ returnSecureToken: true })
      }
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => String(res.status));
      throw new Error(`No se pudo autenticar con Firebase (${res.status}): ${errText.slice(0, 120)}`);
    }
    const data = (await res.json()) as {
      idToken: string;
      refreshToken: string;
      localId: string;
      expiresIn: string;
    };
    const prevUid = this.pcUid;
    this.idToken = data.idToken;
    this.refreshToken = data.refreshToken;
    this.pcUid = data.localId;
    this.tokenExpiresAt = Date.now() + Number(data.expiresIn || 3600) * 1000;
    if (prevUid && prevUid !== this.pcUid) {
      this.pairedPhoneUid = null;
      this.pairedDeviceLabel = null;
      this.pairedAt = null;
    }
    await this.saveState();
    return this.idToken;
  }

  private rtdbUrl(nodePath: string, token: string): string {
    const base = COMPANION_CONFIG.databaseURL.replace(/\/+$/, '');
    const clean = nodePath.replace(/^\/+/, '');
    return `${base}/${clean}.json?auth=${encodeURIComponent(token)}`;
  }

  private async rtdbRequest<T = unknown>(
    method: 'GET' | 'PUT' | 'PATCH' | 'DELETE',
    nodePath: string,
    body?: unknown
  ): Promise<T | null> {
    const token = await this.ensureAuth();
    const res = await fetch(this.rtdbUrl(nodePath, token), {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    if (res.status === 401) {
      const refreshed = await this.ensureAuth(true);
      const retry = await fetch(this.rtdbUrl(nodePath, refreshed), {
        method,
        headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
        body: body !== undefined ? JSON.stringify(body) : undefined
      });
      if (!retry.ok) throw new Error(`RTDB ${method} ${nodePath} failed (${retry.status})`);
      if (method === 'DELETE') return null;
      return (await retry.json()) as T;
    }
    if (!res.ok) {
      throw new Error(`RTDB ${method} ${nodePath} failed (${res.status})`);
    }
    if (method === 'DELETE') return null;
    return (await res.json()) as T;
  }

  private async connectPairedSession(): Promise<void> {
    if (!this.running || !this.pairedPhoneUid || !isCompanionConfigured()) return;
    try {
      await this.ensureAuth();
      if (!this.pcUid) return;

      await this.rtdbRequest('PUT', `hosts/${this.pcUid}/meta`, {
        pcUid: this.pcUid,
        pairedPhoneUid: this.pairedPhoneUid,
        pairedDeviceLabel: this.pairedDeviceLabel || 'Celular vinculado',
        pairedAt: this.pairedAt || new Date().toISOString(),
        hostName: os.hostname(),
        protocolVersion: COMPANION_PROTOCOL_VERSION
      });

      await this.pushDraftSnapshot(this.deps.draftStore.getDraft());
      await this.pushLiveStateNow();

      this.connected = true;
      this.emitPairingStatus();

      if (!this.tokenTimer) {
        this.tokenTimer = setInterval(() => {
          void this.ensureAuth(true).catch(() => {});
        }, TOKEN_REFRESH_INTERVAL_MS);
      }

      if (!this.heartbeatTimer) {
        this.heartbeatTimer = setInterval(() => {
          if (this.pairedPhoneUid && this.pcUid) {
            void this.rtdbRequest('PATCH', `hosts/${this.pcUid}/live`, {
              online: true,
              lastSeenAt: { '.sv': 'timestamp' }
            }).catch(() => {});
          }
        }, HEARTBEAT_INTERVAL_MS);
      }

      this.startCommandsSse(0);
    } catch (err) {
      console.warn('[Companion] Error conectando sesión vinculada:', err);
      this.connected = false;
      this.emitPairingStatus();
      if (this.running && this.pairedPhoneUid) {
        this.commandsReconnectTimer = setTimeout(() => {
          void this.connectPairedSession();
        }, 5000);
      }
    }
  }

  private async setOnline(online: boolean): Promise<void> {
    if (!this.pcUid) return;
    await this.rtdbRequest('PATCH', `hosts/${this.pcUid}/live`, {
      online,
      lastSeenAt: { '.sv': 'timestamp' }
    });
  }

  public notifyLiveStateChanged(): void {
    if (!this.running || !this.pairedPhoneUid || !this.pcUid || !isCompanionConfigured()) return;
    if (this.livePushTimer) return;
    this.livePushTimer = setTimeout(() => {
      this.livePushTimer = null;
      void this.pushLiveStateNow().catch(() => {});
    }, 350);
  }

  public notifyDraftChanged(draft: CampaignDraftState): void {
    if (!this.running || !this.pairedPhoneUid || !this.pcUid || !isCompanionConfigured()) return;
    void this.pushDraftSnapshot(draft).catch(() => {});
    this.notifyLiveStateChanged();
  }

  private async pushLiveStateNow(): Promise<void> {
    if (!this.pcUid || !this.pairedPhoneUid) return;
    const wa = this.deps.getWhatsAppStatus();
    const bulk = this.deps.getBulkSnapshot();
    const leadSync = this.deps.getLeadSyncStatus();
    const draft = this.deps.draftStore.getDraft();
    const appVersion = electron?.app?.getVersion?.() || '2.3.0';

    const payload: Record<string, unknown> = {
      protocolVersion: COMPANION_PROTOCOL_VERSION,
      appVersion,
      online: true,
      lastSeenAt: { '.sv': 'timestamp' },
      waStatus: wa.status,
      waPhone: wa.phone || null,
      isSending: bulk.isSending,
      isPaused: bulk.isPaused,
      progress: {
        queued: Math.max(0, bulk.total - bulk.processed),
        total: bulk.total,
        processed: bulk.processed,
        successCount: bulk.successCount,
        errorCount: bulk.errorCount,
        skippedCount: bulk.skippedCount,
        isSending: bulk.isSending,
        isPaused: bulk.isPaused,
        etaSeconds: bulk.etaSeconds
      },
      activeDelay:
        bulk.currentDelayReason && bulk.currentDelayEndsAt
          ? {
              delay: Math.max(0, bulk.currentDelayEndsAt - Date.now()),
              reason: bulk.currentDelayReason,
              etaSeconds: bulk.etaSeconds,
              startedAtMs: Date.now()
            }
          : null,
      leadSyncPhase: leadSync.phase,
      draftRev: draft.rev,
      contactsCount: draft.contacts.length
    };

    await this.rtdbRequest('PUT', `hosts/${this.pcUid}/live`, payload as unknown as CompanionLiveState);
  }

  private async pushDraftSnapshot(draft: CampaignDraftState): Promise<void> {
    if (!this.pcUid || !this.pairedPhoneUid) return;
    const mediaPublic: Omit<CampaignMediaMeta, 'localPath'> = draft.media.hasMedia
      ? {
          hasMedia: true,
          mediaType: draft.media.mediaType,
          filename: draft.media.filename,
          mimeType: draft.media.mimeType,
          ext: draft.media.ext,
          sizeBytes: draft.media.sizeBytes,
          thumbnailDataUrl: draft.media.thumbnailDataUrl,
          source: draft.media.source
        }
      : { hasMedia: false };

    const meta: CompanionDraftMeta = {
      rev: draft.rev,
      contactsCount: draft.contacts.length,
      messageText: draft.messageText,
      spintaxTags: draft.spintaxTags,
      minDelay: draft.minDelay,
      maxDelay: draft.maxDelay,
      media: mediaPublic
    };

    await Promise.all([
      this.rtdbRequest('PUT', `hosts/${this.pcUid}/draftMeta`, meta),
      this.rtdbRequest('PUT', `hosts/${this.pcUid}/draftContacts`, {
        rev: draft.rev,
        items: draft.contacts.map((c) => ({
          phone: c.phone,
          ...(c.name ? { name: c.name } : {})
        }))
      })
    ]);
  }

  public async generateNewPairingCode(): Promise<{
    ok: boolean;
    error?: string;
    status: CompanionPairingState;
  }> {
    if (!isCompanionConfigured()) {
      return {
        ok: false,
        error: 'El servicio remoto (Firebase) aún no está configurado en esta compilación.',
        status: this.getPairingStatus()
      };
    }

    try {
      await this.ensureAuth();
      if (!this.pcUid) {
        throw new Error('No se obtuvo un identificador de PC.');
      }

      if (this.activePairingCode) {
        const oldCode = this.activePairingCode;
        void this.rtdbRequest('DELETE', `pairings/${oldCode}`).catch(() => {});
      }
      if (this.pairingSseAbort) {
        this.pairingSseAbort.abort();
        this.pairingSseAbort = null;
      }
      if (this.pairingExpiryTimer) {
        clearTimeout(this.pairingExpiryTimer);
        this.pairingExpiryTimer = null;
      }

      const code = generatePairingCode();
      const expiresAt = Date.now() + PAIRING_TTL_MS;

      await this.rtdbRequest('PUT', `pairings/${code}`, {
        meta: {
          pcUid: this.pcUid,
          hostName: os.hostname(),
          protocolVersion: COMPANION_PROTOCOL_VERSION,
          expiresAt
        }
      });

      const basePwa = (COMPANION_CONFIG.pwaUrl || '').replace(/\/+$/, '');
      const qrContent = basePwa ? `${basePwa}/?code=${encodeURIComponent(code)}` : code;
      const qrDataUrl = await qrcode.toDataURL(qrContent, { width: 240, margin: 1 });

      this.activePairingCode = code;
      this.activePairingExpiresAt = expiresAt;
      this.activePairingQrDataUrl = qrDataUrl;
      this.emitPairingStatus();

      this.startPairingClaimSse(code);

      this.pairingExpiryTimer = setTimeout(() => {
        if (this.activePairingCode === code) {
          this.activePairingCode = null;
          this.activePairingExpiresAt = null;
          this.activePairingQrDataUrl = null;
          if (this.pairingSseAbort) {
            this.pairingSseAbort.abort();
            this.pairingSseAbort = null;
          }
          void this.rtdbRequest('DELETE', `pairings/${code}`).catch(() => {});
          this.emitPairingStatus();
        }
      }, PAIRING_TTL_MS);

      return { ok: true, status: this.getPairingStatus() };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'No se pudo generar el código de vinculación.';
      return { ok: false, error: msg, status: this.getPairingStatus() };
    }
  }

  public async revokePairedPhone(): Promise<{ ok: boolean; status: CompanionPairingState }> {
    const hadPcUid = this.pcUid;
    this.pairedPhoneUid = null;
    this.pairedDeviceLabel = null;
    this.pairedAt = null;
    this.connected = false;
    this.clearTimers();
    this.abortSseStreams();
    await this.saveState();

    if (hadPcUid && isCompanionConfigured()) {
      try {
        await this.rtdbRequest('PATCH', `hosts/${hadPcUid}/meta`, {
          pairedPhoneUid: null,
          pairedDeviceLabel: null,
          pairedAt: null
        });
        await this.rtdbRequest('DELETE', `hosts/${hadPcUid}/commands`).catch(() => {});
        await this.rtdbRequest('DELETE', `hosts/${hadPcUid}/pendingMediaUpload`).catch(() => {});
      } catch {
        // ignore network error on revoke
      }
    }

    this.emitPairingStatus();
    return { ok: true, status: this.getPairingStatus() };
  }

  private startPairingClaimSse(code: string) {
    const abort = new AbortController();
    this.pairingSseAbort = abort;

    void this.openSseStream(
      `pairings/${code}/claim`,
      abort.signal,
      async (_eventType, payload) => {
        if (!payload || typeof payload !== 'object') return;
        const data = (payload as { data?: unknown }).data;
        if (!data || typeof data !== 'object') return;
        const claim = data as { phoneUid?: string; deviceLabel?: string };
        if (!claim.phoneUid || this.activePairingCode !== code) return;

        await this.completePairingClaim(code, claim.phoneUid, claim.deviceLabel || 'Celular');
      },
      () => {
        // pairing stream closed
      }
    );
  }

  private async completePairingClaim(code: string, phoneUid: string, deviceLabel: string) {
    if (!this.pcUid) return;
    if (this.pairingSseAbort) {
      this.pairingSseAbort.abort();
      this.pairingSseAbort = null;
    }
    if (this.pairingExpiryTimer) {
      clearTimeout(this.pairingExpiryTimer);
      this.pairingExpiryTimer = null;
    }

    const nowIso = new Date().toISOString();
    this.pairedPhoneUid = phoneUid;
    this.pairedDeviceLabel = deviceLabel.slice(0, 64);
    this.pairedAt = nowIso;
    this.activePairingCode = null;
    this.activePairingExpiresAt = null;
    this.activePairingQrDataUrl = null;
    await this.saveState();

    await this.rtdbRequest('PUT', `hosts/${this.pcUid}/meta`, {
      pcUid: this.pcUid,
      pairedPhoneUid: this.pairedPhoneUid,
      pairedDeviceLabel: this.pairedDeviceLabel,
      pairedAt: this.pairedAt,
      hostName: os.hostname(),
      protocolVersion: COMPANION_PROTOCOL_VERSION
    });

    await this.rtdbRequest('PUT', `pairings/${code}/ack`, {
      pcUid: this.pcUid,
      hostName: os.hostname(),
      protocolVersion: COMPANION_PROTOCOL_VERSION,
      pairedAt: nowIso
    });

    setTimeout(() => {
      void this.rtdbRequest('DELETE', `pairings/${code}`).catch(() => {});
    }, PAIRING_ACK_GRACE_MS);

    this.emitPairingStatus();
    await this.connectPairedSession();
  }

  private startCommandsSse(attempt: number) {
    if (!this.running || !this.pairedPhoneUid || !this.pcUid) return;
    if (this.commandsSseAbort) {
      this.commandsSseAbort.abort();
      this.commandsSseAbort = null;
    }

    const abort = new AbortController();
    this.commandsSseAbort = abort;

    void this.openSseStream(
      `hosts/${this.pcUid}/commands`,
      abort.signal,
      async (eventType, payload) => {
        if (eventType === 'auth_revoked' || eventType === 'cancel') {
          abort.abort();
          if (this.running && this.pairedPhoneUid) {
            await this.ensureAuth(true).catch(() => {});
            this.startCommandsSse(0);
          }
          return;
        }
        if (eventType !== 'put' && eventType !== 'patch') return;
        if (!payload || typeof payload !== 'object') return;
        const { path: eventPath, data } = payload as { path?: string; data?: unknown };
        if (!data || typeof data !== 'object') return;

        if (eventPath === '/' || !eventPath) {
          const entries = Object.entries(data as Record<string, unknown>);
          for (const [cmdId, rawCmd] of entries) {
            if (rawCmd && typeof rawCmd === 'object') {
              void this.handleIncomingCommand(cmdId, rawCmd as Partial<CompanionCommandWire>);
            }
          }
        } else {
          const cmdId = eventPath.replace(/^\/+/, '').split('/')[0];
          if (cmdId) {
            void this.handleIncomingCommand(cmdId, data as Partial<CompanionCommandWire>);
          }
        }
      },
      () => {
        if (!this.running || !this.pairedPhoneUid) return;
        if (this.commandsSseAbort !== abort) return;
        this.connected = false;
        this.emitPairingStatus();
        const delayMs = Math.min(30_000, 1000 * Math.pow(2, Math.min(attempt, 5)));
        this.commandsReconnectTimer = setTimeout(() => {
          this.startCommandsSse(attempt + 1);
        }, delayMs);
      }
    );
  }

  private async openSseStream(
    nodePath: string,
    signal: AbortSignal,
    onEvent: (eventType: string, payload: unknown) => Promise<void> | void,
    onClose: () => void
  ): Promise<void> {
    let watchdog: NodeJS.Timeout | null = null;
    const resetWatchdog = () => {
      if (watchdog) clearTimeout(watchdog);
      watchdog = setTimeout(() => {
        if (!signal.aborted) {
          onClose();
        }
      }, SSE_WATCHDOG_MS);
    };

    try {
      const token = await this.ensureAuth();
      const res = await fetch(this.rtdbUrl(nodePath, token), {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        signal
      });
      if (!res.ok || !res.body) {
        onClose();
        return;
      }

      this.connected = true;
      this.emitPairingStatus();
      resetWatchdog();

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let currentEvent = 'message';
      let currentDataLines: string[] = [];

      while (!signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        resetWatchdog();
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx = buffer.indexOf('\n');
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx).replace(/\r$/, '');
          buffer = buffer.slice(newlineIdx + 1);
          newlineIdx = buffer.indexOf('\n');

          if (line === '') {
            if (currentDataLines.length > 0) {
              const rawData = currentDataLines.join('\n');
              let parsed: unknown = rawData;
              try {
                parsed = JSON.parse(rawData);
              } catch {
                // keep string
              }
              await onEvent(currentEvent, parsed);
            } else if (currentEvent === 'auth_revoked' || currentEvent === 'cancel') {
              await onEvent(currentEvent, null);
            }
            currentEvent = 'message';
            currentDataLines = [];
          } else if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:')) {
            currentDataLines.push(line.slice(5).trim());
          }
        }
      }
    } catch {
      // stream aborted or network error
    } finally {
      if (watchdog) clearTimeout(watchdog);
      if (!signal.aborted) {
        onClose();
      }
    }
  }

  private rememberCommandId(cmdId: string): boolean {
    if (this.processedCommandIds.includes(cmdId)) return false;
    this.processedCommandIds.push(cmdId);
    if (this.processedCommandIds.length > MAX_PROCESSED_CMD_IDS) {
      this.processedCommandIds.shift();
    }
    return true;
  }

  private async writeAck(cmdId: string, ack: CompanionCommandAck): Promise<void> {
    if (!this.pcUid) return;
    await this.rtdbRequest('PUT', `hosts/${this.pcUid}/acks/${cmdId}`, ack).catch(() => {});
  }

  private async handleIncomingCommand(cmdId: string, raw: Partial<CompanionCommandWire>): Promise<void> {
    if (!this.pcUid) return;
    if (!this.rememberCommandId(cmdId)) return;

    const cleanup = () => this.rtdbRequest('DELETE', `hosts/${this.pcUid}/commands/${cmdId}`).catch(() => {});

    try {
      const createdAt = typeof raw.createdAt === 'number' ? raw.createdAt : 0;
      const ttlMs = typeof raw.ttlMs === 'number' && raw.ttlMs > 0 ? raw.ttlMs : COMMAND_TTL_MS;
      if (createdAt > 0 && Date.now() - createdAt > ttlMs) {
        await this.writeAck(cmdId, {
          commandId: cmdId,
          status: 'rejected',
          error: 'Comando expirado (más de 30s).',
          processedAt: Date.now()
        });
        await cleanup();
        return;
      }

      let payload: Record<string, unknown> = {};
      if (typeof raw.payloadJson === 'string' && raw.payloadJson.trim()) {
        payload = JSON.parse(raw.payloadJson) as Record<string, unknown>;
      }

      const result = await this.executeCommand(raw.type || '', payload);
      await this.writeAck(cmdId, {
        commandId: cmdId,
        status: result.ok ? 'done' : 'error',
        error: result.error,
        data: result.data,
        rev: result.rev,
        processedAt: Date.now()
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error ejecutando comando remoto.';
      await this.writeAck(cmdId, {
        commandId: cmdId,
        status: 'error',
        error: msg,
        processedAt: Date.now()
      });
    } finally {
      await cleanup();
    }
  }

  private async executeCommand(
    type: string,
    payload: Record<string, unknown>
  ): Promise<{ ok: boolean; error?: string; data?: unknown; rev?: number }> {
    switch (type) {
      case 'update-draft': {
        const patch: {
          messageText?: string;
          minDelay?: number;
          maxDelay?: number;
          spintaxTags?: Array<{ label: string; value: string }>;
        } = {};
        if (typeof payload.messageText === 'string') patch.messageText = payload.messageText;
        if (typeof payload.minDelay === 'number') patch.minDelay = payload.minDelay;
        if (typeof payload.maxDelay === 'number') patch.maxDelay = payload.maxDelay;
        if (Array.isArray(payload.spintaxTags)) {
          patch.spintaxTags = payload.spintaxTags as Array<{ label: string; value: string }>;
        }
        const res = await this.deps.draftStore.patchDraft(patch, 'mobile');
        if (res.ok) {
          await this.pushDraftSnapshot(res.draft);
          await this.pushLiveStateNow();
        }
        return { ok: res.ok, error: res.reason, rev: res.draft.rev };
      }

      case 'add-contacts': {
        const contacts = Array.isArray(payload.contacts)
          ? (payload.contacts as Array<{ phone: string; name?: string }>)
          : [];
        const res = await this.deps.draftStore.addContacts(contacts, 'mobile');
        if (res.ok) {
          await this.pushDraftSnapshot(res.draft);
          await this.pushLiveStateNow();
        }
        return { ok: res.ok, error: res.reason, data: { addedCount: res.addedCount || 0 }, rev: res.draft.rev };
      }

      case 'clear-contacts': {
        const res = await this.deps.draftStore.clearContacts('mobile');
        if (res.ok) {
          await this.pushDraftSnapshot(res.draft);
          await this.pushLiveStateNow();
        }
        return { ok: res.ok, error: res.reason, rev: res.draft.rev };
      }

      case 'clear-media': {
        const res = await this.deps.draftStore.clearMedia('mobile');
        if (res.ok) {
          await this.pushDraftSnapshot(res.draft);
          await this.pushLiveStateNow();
        }
        return { ok: res.ok, error: res.reason, rev: res.draft.rev };
      }

      case 'attach-uploaded-media': {
        return this.handleAttachUploadedMedia(String(payload.uploadId || ''));
      }

      case 'capture-self-media': {
        const sinceMs = typeof payload.sinceMs === 'number' ? payload.sinceMs : Date.now() - 120_000;
        const captured = await this.deps.captureSelfMedia(sinceMs, 12_000);
        if (!captured) {
          return {
            ok: false,
            error: 'No se detectó ningún archivo reciente en tu chat propio. Envíalo a tu número y vuelve a tocar "Enviado".'
          };
        }
        await fs.mkdir(this.remoteMediaDir, { recursive: true });
        const localPath = path.join(this.remoteMediaDir, captured.fileName);
        await fs.writeFile(localPath, captured.buffer);

        const candidateId = crypto.randomUUID();
        const candidate: SelfMediaCandidate = {
          candidateId,
          mediaType: captured.mediaType,
          filename: captured.fileName,
          mimeType: captured.mimeType,
          sizeBytes: captured.sizeBytes,
          thumbnailDataUrl: captured.thumbnailDataUrl || undefined,
          capturedAtMs: captured.capturedAt
        };
        this.pendingSelfMedia.set(candidateId, {
          candidate,
          localPath,
          ext: captured.ext,
          createdAt: Date.now()
        });
        return { ok: true, data: candidate };
      }

      case 'confirm-self-media': {
        const candidateId = String(payload.candidateId || '');
        const entry = this.pendingSelfMedia.get(candidateId);
        if (!entry) {
          return { ok: false, error: 'El archivo capturado ya expiró. Vuelve a intentar.' };
        }
        const media: CampaignMediaMeta = {
          hasMedia: true,
          mediaType: entry.candidate.mediaType,
          filename: entry.candidate.filename,
          mimeType: entry.candidate.mimeType,
          ext: entry.ext,
          sizeBytes: entry.candidate.sizeBytes,
          localPath: entry.localPath,
          thumbnailDataUrl: entry.candidate.thumbnailDataUrl,
          source: 'wa-self-chat'
        };
        const res = await this.deps.draftStore.setMedia(media, 'mobile');
        if (res.ok) {
          this.pendingSelfMedia.delete(candidateId);
          await this.pushDraftSnapshot(res.draft);
          await this.pushLiveStateNow();
        }
        return { ok: res.ok, error: res.reason, rev: res.draft.rev };
      }

      case 'start-campaign': {
        return this.deps.startCampaignFromDraft();
      }

      case 'pause-campaign': {
        return this.deps.pauseCampaign();
      }

      case 'resume-campaign': {
        return this.deps.resumeCampaign();
      }

      case 'stop-campaign': {
        return this.deps.stopCampaign();
      }

      case 'extract-leads': {
        const filter = (payload.filter || {}) as LeadExtractionFilter;
        const result = await this.deps.extractLeads(filter);
        if (!result.ok) {
          return { ok: false, error: result.error || 'No se pudieron extraer leads.' };
        }
        const extractionId = crypto.randomUUID();
        this.cachedExtractions.set(extractionId, {
          leads: result.leads,
          createdAt: Date.now()
        });
        if (this.cachedExtractions.size > 5) {
          const oldest = this.cachedExtractions.keys().next().value;
          if (oldest) this.cachedExtractions.delete(oldest);
        }

        const ackData: RemoteLeadExtractAckData = {
          extractionId,
          totalFound: result.totalFound,
          phoneCount: result.phoneCount,
          lidOnlyCount: result.lidOnlyCount,
          excludedSavedCount: result.excludedSavedCount,
          excludedBlacklistedCount: result.excludedBlacklistedCount,
          truncated: result.leads.length > MAX_ACK_LEADS,
          leads: result.leads.slice(0, MAX_ACK_LEADS)
        };
        return { ok: true, data: ackData };
      }

      case 'stage-extracted-leads': {
        const extractionId = String(payload.extractionId || '');
        const cached = this.cachedExtractions.get(extractionId);
        if (!cached) {
          return { ok: false, error: 'La extracción expiró. Ejecuta una nueva extracción.' };
        }
        const contacts = cached.leads.map((l) => ({
          phone: l.phone ? l.phone : l.targetId,
          name: l.name,
          lidJid: l.lidJid
        }));
        const res = await this.deps.draftStore.addContacts(contacts, 'mobile');
        if (res.ok) {
          await this.pushDraftSnapshot(res.draft);
          await this.pushLiveStateNow();
        }
        return { ok: res.ok, error: res.reason, data: { addedCount: res.addedCount || 0 }, rev: res.draft.rev };
      }

      default:
        return { ok: false, error: `Comando remoto no soportado: ${type}` };
    }
  }

  private async handleAttachUploadedMedia(
    expectedUploadId: string
  ): Promise<{ ok: boolean; error?: string; data?: unknown; rev?: number }> {
    if (!this.pcUid) return { ok: false, error: 'Host no inicializado.' };
    try {
      const uploaded = await this.rtdbRequest<{
        uploadId?: string;
        fileName?: string;
        mimeType?: string;
        base64?: string;
      }>('GET', `hosts/${this.pcUid}/pendingMediaUpload`);

      if (!uploaded || !uploaded.base64) {
        return { ok: false, error: 'No se encontró la imagen subida en el canal temporal.' };
      }
      if (expectedUploadId && uploaded.uploadId && uploaded.uploadId !== expectedUploadId) {
        return { ok: false, error: 'La imagen temporal no coincide con la solicitud actual.' };
      }

      const cleanBase64 = uploaded.base64.replace(/^data:image\/[a-z0-9.+-]+;base64,/i, '');
      const buffer = Buffer.from(cleanBase64, 'base64');
      if (buffer.length === 0 || buffer.length > MAX_DIRECT_IMAGE_BYTES) {
        return { ok: false, error: 'La imagen supera el tamaño máximo permitido (1.1 MB).' };
      }

      const mimeType = uploaded.mimeType && uploaded.mimeType.startsWith('image/') ? uploaded.mimeType : 'image/jpeg';
      const rawExt = mimeType.split('/')[1]?.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'jpg';
      const ext = rawExt === 'jpeg' ? 'jpg' : rawExt;
      const safeName = (uploaded.fileName || `MOBILE_IMG_${Date.now()}.${ext}`).replace(/[^a-zA-Z0-9._-]/g, '_');

      await fs.mkdir(this.remoteMediaDir, { recursive: true });
      const localPath = path.join(this.remoteMediaDir, `${Date.now()}_${safeName}`);
      await fs.writeFile(localPath, buffer);

      const thumbnailDataUrl = await this.imageProcessor.generateThumbnailDataUrl(buffer, 320);
      const media: CampaignMediaMeta = {
        hasMedia: true,
        mediaType: 'image',
        filename: safeName,
        mimeType,
        ext,
        sizeBytes: buffer.length,
        localPath,
        thumbnailDataUrl,
        source: 'pwa-direct'
      };

      const res = await this.deps.draftStore.setMedia(media, 'mobile');
      if (res.ok) {
        await this.pushDraftSnapshot(res.draft);
        await this.pushLiveStateNow();
      }
      return { ok: res.ok, error: res.reason, rev: res.draft.rev };
    } finally {
      await this.rtdbRequest('DELETE', `hosts/${this.pcUid}/pendingMediaUpload`).catch(() => {});
    }
  }
}

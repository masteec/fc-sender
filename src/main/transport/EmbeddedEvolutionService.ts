import fs from 'fs/promises';
import path from 'path';
import qrcode from 'qrcode';
import pino from 'pino';
import type { WAMessage } from '@whiskeysockets/baileys';
import { interruptibleSleep } from '../services/delaysEngine';
import { ImageVariantProcessor } from '../services/imageProcessor';
import {
  extractTextFromWAMessage,
  normalizeTimestampMs,
  unwrapMessageContent,
  type HistorySetInput,
  type HistoryStatusInput,
  type LeadIndexStore
} from '../services/leadIndexStore';
import { isLidRecipient, normalizeJidPhoneDigits, stripJidDevice } from '../../shared/phoneUtils';
import type { ITransportService, RegistrationCheckResult, SendResult } from './ITransportService';

export interface CapturedSelfMedia {
  buffer: Buffer;
  mediaType: 'image' | 'video';
  mimeType: string;
  ext: string;
  fileName: string;
  sizeBytes: number;
  thumbnailDataUrl: string;
  messageId: string;
  capturedAt: number;
}

interface SelfMediaEntry {
  msg: WAMessage;
  receivedAtMs: number;
  messageId: string;
  mediaType: 'image' | 'video';
  mimeType: string;
  ext: string;
  sizeBytes?: number;
  jpegThumbnail?: Uint8Array | null;
}

export interface EvolutionConnectionPayload {
  status: 'DISCONNECTED' | 'CONNECTING' | 'READY';
  qr?: string;
  phone?: string;
  name?: string;
  error?: string;
  message?: string;
  disconnectCode?: number;
  reconnectAttempt?: number;
  needsManualReset?: boolean;
}

type BaileysModule = typeof import('@whiskeysockets/baileys');
type WASocketType = ReturnType<BaileysModule['default']>;

const FULL_HISTORY_MARKER = '.full_history_paired';
const MAX_SELF_MEDIA_BUFFER = 5;
const MAX_SELF_MEDIA_DOWNLOAD_BYTES = 25 * 1024 * 1024;
const KEEP_ALIVE_INTERVAL_MS = 25_000;
const CONNECT_TIMEOUT_MS = 30_000;
const MAX_BAD_SESSION_RETRIES = 2;

export class EmbeddedEvolutionService implements ITransportService {
  private authDir: string;
  private sock: WASocketType | null = null;
  private logger = pino({ level: 'silent' });
  private ownLid: string | null = null;
  private downloadMediaMessageFn: BaileysModule['downloadMediaMessage'] | null = null;
  private selfMediaBuffer: SelfMediaEntry[] = [];
  private selfMediaWaiters: Array<(entry: SelfMediaEntry) => void> = [];
  private readyWaiters: Array<(ok: boolean) => void> = [];
  private imageProcessor = new ImageVariantProcessor();
  private ready = false;
  private stopped = false;
  private isLoggingOut = false;
  private pendingFreshPairing = false;
  private generation = 0;
  private consecutiveFailures = 0;
  private badSessionRetries = 0;
  private cachedBaileysVersion: [number, number, number] | undefined;
  private logoutInFlight: Promise<void> | null = null;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private onStatus: (payload: EvolutionConnectionPayload) => void;
  private onIncomingText?: (senderIds: string[], text: string) => void;
  private leadIndexStore?: LeadIndexStore;

  constructor(
    authDir: string,
    onStatus: (payload: EvolutionConnectionPayload) => void,
    onIncomingText?: (senderIds: string[], text: string) => void,
    leadIndexStore?: LeadIndexStore
  ) {
    this.authDir = authDir;
    this.onStatus = onStatus;
    this.onIncomingText = onIncomingText;
    this.leadIndexStore = leadIndexStore;
  }

  public isReady(): boolean {
    return this.ready && Boolean(this.sock?.user?.id);
  }

  private resolveReadyWaiters(ok: boolean) {
    if (this.readyWaiters.length === 0) return;
    const waiters = this.readyWaiters.splice(0, this.readyWaiters.length);
    for (const resolve of waiters) {
      resolve(ok);
    }
  }

  public async waitUntilReady(timeoutMs = 20_000, signal?: AbortSignal): Promise<boolean> {
    if (this.isReady()) return true;
    if (this.stopped || this.isLoggingOut || signal?.aborted) return false;
    if (!this.sock && !this.reconnectTimer) {
      this.reconnectIfNeeded();
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const done = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.readyWaiters = this.readyWaiters.filter((w) => w !== onReady);
        resolve(ok);
      };
      const onReady = (ok: boolean) => done(ok && this.isReady());
      const onAbort = () => done(false);
      const timer = setTimeout(() => done(this.isReady()), timeoutMs);

      signal?.addEventListener('abort', onAbort, { once: true });
      this.readyWaiters.push(onReady);
    });
  }

  public reconnectIfNeeded(): void {
    if (this.stopped || this.isLoggingOut || this.isReady()) return;
    this.consecutiveFailures = 0;
    this.badSessionRetries = 0;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (!this.sock) {
      void this.start();
    }
  }

  public getConnectedPhone(): string | null {
    const rawId = this.sock?.user?.id;
    if (!rawId) return null;
    const userPart = rawId.split('@')[0]?.split(':')[0] || '';
    const digits = userPart.replace(/\D/g, '');
    return digits || null;
  }

  private getOwnJid(): string | null {
    const digits = this.getConnectedPhone();
    return digits ? `${digits}@s.whatsapp.net` : null;
  }

  private toJid(recipient: string): string {
    const trimmed = (recipient || '').trim();
    if (trimmed.includes('@')) {
      return stripJidDevice(trimmed).toLowerCase();
    }
    const clean = trimmed.replace(/\D/g, '');
    return `${clean}@s.whatsapp.net`;
  }

  public async resolveLidToPhone(lidJid: string): Promise<string | null> {
    if (!this.sock || !this.ready) return null;
    const cleanLid = stripJidDevice(lidJid).toLowerCase();
    if (!isLidRecipient(cleanLid)) return null;
    try {
      const repo = (this.sock as unknown as {
        signalRepository?: { lidMapping?: { getPNForLID?: (lid: string) => Promise<string | null | undefined> } };
      }).signalRepository;
      const pn = await repo?.lidMapping?.getPNForLID?.(cleanLid);
      if (!pn) return null;
      return normalizeJidPhoneDigits(pn);
    } catch {
      return null;
    }
  }

  public async start(): Promise<void> {
    if (this.stopped || this.isLoggingOut) return;
    const myGen = ++this.generation;
    this.ready = false;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {
        // ignore close error
      }
      this.sock = null;
    }

    try {
      this.onStatus({ status: 'CONNECTING', message: 'Iniciando motor Evolution...' });
      await fs.mkdir(this.authDir, { recursive: true });
      if (this.stopped || this.isLoggingOut || myGen !== this.generation) return;

      let hasCreds = false;
      try {
        await fs.access(path.join(this.authDir, 'creds.json'));
        hasCreds = true;
      } catch {
        hasCreds = false;
      }

      let hasFullHistoryMarker = false;
      try {
        await fs.access(path.join(this.authDir, FULL_HISTORY_MARKER));
        hasFullHistoryMarker = true;
      } catch {
        hasFullHistoryMarker = false;
      }

      if (!hasCreds) {
        this.pendingFreshPairing = true;
      }

      // Sesiones previas (v2.1.2) vinculadas con syncFullHistory:false usaron webSubPlatform=WEB_BROWSER.
      // Cambiar a syncFullHistory:true sobre un creds.json legacy cambia webSubPlatform a WIN32 y WhatsApp rechaza el login.
      const enableFullHistory = !hasCreds || hasFullHistoryMarker || this.pendingFreshPairing;

      const baileys = await import('@whiskeysockets/baileys');
      if (this.stopped || this.isLoggingOut || myGen !== this.generation) return;

      const makeWASocket = baileys.default || baileys.makeWASocket;
      const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, downloadMediaMessage } = baileys;
      this.downloadMediaMessageFn = downloadMediaMessage;

      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
      if (this.stopped || this.isLoggingOut || myGen !== this.generation) return;

      let version = this.cachedBaileysVersion;
      if (!version) {
        try {
          const latest = await Promise.race([
            fetchLatestBaileysVersion(),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000))
          ]);
          if (latest?.version) {
            version = latest.version;
            this.cachedBaileysVersion = version;
          }
        } catch {
          version = undefined;
        }
      }

      if (this.stopped || this.isLoggingOut || myGen !== this.generation) return;

      // ['FCSender Evolution', 'Desktop', '2.3.2'] muestra la app identificada como FCSender Evolution
      // en Dispositivos Vinculados y mantiene webSubPlatform=WEB_BROWSER (evitando el cierre 428 de WIN32/DARWIN).
      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger: this.logger,
        printQRInTerminal: false,
        browser: ['FCSender Evolution', 'Desktop', '2.3.2'],
        syncFullHistory: enableFullHistory,
        ...(enableFullHistory ? { shouldSyncHistoryMessage: () => true } : {}),
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false,
        keepAliveIntervalMs: KEEP_ALIVE_INTERVAL_MS,
        connectTimeoutMs: CONNECT_TIMEOUT_MS,
        retryRequestDelayMs: 500
      });

      this.sock = sock;

      sock.ev.on('creds.update', async () => {
        if (this.sock !== sock || this.isLoggingOut || myGen !== this.generation) return;
        await saveCreds();
      });

      sock.ev.on('messaging-history.set', (payload) => {
        if (this.sock !== sock || myGen !== this.generation) return;
        this.leadIndexStore?.ingestHistorySet(payload as unknown as HistorySetInput);
      });

      sock.ev.on('messaging-history.status', (statusPayload) => {
        if (this.sock !== sock || myGen !== this.generation) return;
        this.leadIndexStore?.ingestHistoryStatus(statusPayload as unknown as HistoryStatusInput);
      });

      sock.ev.on('contacts.upsert', (contacts) => {
        if (this.sock !== sock || myGen !== this.generation) return;
        this.leadIndexStore?.ingestContactsUpsert(contacts);
      });

      sock.ev.on('contacts.update', (contacts) => {
        if (this.sock !== sock || myGen !== this.generation) return;
        this.leadIndexStore?.ingestContactsUpdate(contacts);
      });

      sock.ev.on('lid-mapping.update', (mapping) => {
        if (this.sock !== sock || myGen !== this.generation) return;
        this.leadIndexStore?.ingestLidMappings([mapping]);
      });

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock || myGen !== this.generation) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.ready = false;
          this.consecutiveFailures = 0;
          this.pendingFreshPairing = true;
          try {
            const qrDataUrl = await qrcode.toDataURL(qr, { width: 280, margin: 1 });
            if (this.sock !== sock || myGen !== this.generation) return;
            this.onStatus({
              status: 'DISCONNECTED',
              qr: qrDataUrl,
              message: 'Escanea el código QR desde tu WhatsApp'
            });
          } catch {
            this.onStatus({ status: 'DISCONNECTED', error: 'No se pudo generar el código QR' });
          }
        }

        if (connection === 'connecting') {
          this.ready = false;
          this.onStatus({ status: 'CONNECTING', message: 'Conectando con WhatsApp...' });
        }

        if (connection === 'open') {
          this.ready = true;
          this.consecutiveFailures = 0;
          this.badSessionRetries = 0;
          const phone = this.getConnectedPhone();
          const name = sock.user?.name || '';
          const rawOwnLid = (sock.user as { lid?: string } | undefined)?.lid || null;
          this.ownLid = rawOwnLid ? stripJidDevice(rawOwnLid).toLowerCase() : null;
          const isLegacySession = !enableFullHistory;

          if (enableFullHistory && !hasFullHistoryMarker) {
            await fs.writeFile(path.join(this.authDir, FULL_HISTORY_MARKER), new Date().toISOString(), 'utf-8').catch(() => {});
            hasFullHistoryMarker = true;
          }
          this.pendingFreshPairing = false;
          this.resolveReadyWaiters(true);

          if (phone && this.leadIndexStore) {
            void this.leadIndexStore.attachAccount(phone, isLegacySession, this.ownLid);
          }
          this.onStatus({
            status: 'READY',
            phone: phone || undefined,
            name: name || undefined,
            message: phone ? `Conectado · +${phone}` : 'Sesión activa'
          });
        }

        if (connection === 'close') {
          this.ready = false;
          this.ownLid = null;
          if (this.isLoggingOut || myGen !== this.generation) return;

          const errObj = lastDisconnect?.error as { output?: { statusCode?: number }; message?: string } | undefined;
          const statusCode = errObj?.output?.statusCode;
          const errMsg = errObj?.message;
          const isRestartRequired = statusCode === DisconnectReason.restartRequired;
          const isConnectionReplaced = statusCode === DisconnectReason.connectionReplaced;
          const isDefinitelyLoggedOut =
            statusCode === DisconnectReason.loggedOut ||
            statusCode === DisconnectReason.multideviceMismatch;
          const isRecoverableSessionErr =
            statusCode === DisconnectReason.badSession ||
            statusCode === 403 ||
            statusCode === 405;

          console.warn('[Evolution] connection.close', {
            statusCode,
            message: errMsg,
            consecutiveFailures: this.consecutiveFailures,
            badSessionRetries: this.badSessionRetries
          });

          if (this.stopped) {
            this.resolveReadyWaiters(false);
            this.onStatus({ status: 'DISCONNECTED', message: 'Motor detenido' });
            return;
          }

          if (isConnectionReplaced) {
            this.sock = null;
            this.resolveReadyWaiters(false);
            this.onStatus({
              status: 'DISCONNECTED',
              disconnectCode: statusCode,
              needsManualReset: true,
              error: 'La sesión fue reemplazada por otra conexión activa.',
              message: 'Tu sesión de WhatsApp fue reemplazada en otro dispositivo o ventana. Usa "Reintentar conexión" o genera un nuevo QR.'
            });
            return;
          }

          if (statusCode === 405) {
            this.cachedBaileysVersion = undefined;
            this.consecutiveFailures++;
            this.onStatus({
              status: 'CONNECTING',
              disconnectCode: statusCode,
              reconnectAttempt: this.consecutiveFailures,
              message: 'Actualizando protocolo de WhatsApp y reconectando...'
            });
            this.sock = null;
            this.reconnectTimer = setTimeout(() => {
              void this.start();
            }, 2500);
            return;
          }

          if (isRecoverableSessionErr && this.badSessionRetries < MAX_BAD_SESSION_RETRIES) {
            this.badSessionRetries++;
            this.cachedBaileysVersion = undefined;
            this.onStatus({
              status: 'CONNECTING',
              disconnectCode: statusCode,
              reconnectAttempt: this.badSessionRetries,
              message: `Restaurando sesión de WhatsApp (reintento ${this.badSessionRetries}/${MAX_BAD_SESSION_RETRIES})...`
            });
            this.sock = null;
            this.reconnectTimer = setTimeout(() => {
              void this.start();
            }, 3000 * this.badSessionRetries);
            return;
          }

          if (isDefinitelyLoggedOut || isRecoverableSessionErr) {
            this.consecutiveFailures = 0;
            this.badSessionRetries = 0;
            this.pendingFreshPairing = true;
            this.resolveReadyWaiters(false);
            this.onStatus({
              status: 'CONNECTING',
              disconnectCode: statusCode,
              message: `Sesión cerrada o expirada${statusCode ? ` (código ${statusCode})` : ''}. Generando nuevo QR...`
            });
            await this.leadIndexStore?.detachAccount();
            await fs.rm(this.authDir, { recursive: true, force: true }).catch(() => {});
            if (this.stopped || this.isLoggingOut || myGen !== this.generation) return;
            this.sock = null;
            this.reconnectTimer = setTimeout(() => {
              void this.start();
            }, 800);
            return;
          }

          if (!isRestartRequired) {
            this.consecutiveFailures++;
          }

          const backoffMs = isRestartRequired
            ? 500
            : Math.min(60_000, 2000 * Math.pow(2, Math.min(Math.max(0, this.consecutiveFailures - 1), 4)));

          this.onStatus({
            status: 'CONNECTING',
            disconnectCode: statusCode,
            reconnectAttempt: this.consecutiveFailures,
            error: errMsg,
            message: isRestartRequired
              ? 'Completando vinculación con WhatsApp...'
              : `Reconectando sesión de WhatsApp en ${Math.round(backoffMs / 1000)}s (intento ${this.consecutiveFailures})${
                  statusCode ? ` · código ${statusCode}` : ''
                }...`
          });
          this.sock = null;
          this.reconnectTimer = setTimeout(() => {
            void this.start();
          }, backoffMs);
        }
      });

      sock.ev.on('messages.upsert', ({ messages, type }) => {
        if (this.sock !== sock || myGen !== this.generation) return;
        this.leadIndexStore?.ingestMessagesUpsert(messages);
        this.recordSelfChatMedia(messages);

        if (type !== 'notify' || !this.onIncomingText) return;
        for (const msg of messages) {
          if (msg.key?.fromMe) continue;
          const remote = msg.key?.remoteJid || '';
          if (!remote || remote.endsWith('@g.us') || remote === 'status@broadcast' || remote.endsWith('@newsletter')) continue;

          const cleanRemote = stripJidDevice(remote).toLowerCase();
          const rawAlt = (msg.key as { remoteJidAlt?: string }).remoteJidAlt || '';
          const cleanAlt = rawAlt ? stripJidDevice(rawAlt).toLowerCase() : '';

          const senderIds: string[] = [];
          if (isLidRecipient(cleanRemote)) {
            senderIds.push(cleanRemote);
            if (cleanAlt && !isLidRecipient(cleanAlt)) {
              const altDigits = normalizeJidPhoneDigits(cleanAlt);
              if (altDigits) senderIds.push(altDigits);
            }
          } else {
            const digits = normalizeJidPhoneDigits(cleanRemote);
            if (digits) senderIds.push(digits);
            if (cleanAlt && isLidRecipient(cleanAlt)) {
              senderIds.push(cleanAlt);
            }
          }

          const text = extractTextFromWAMessage(msg) || '';
          if (senderIds.length > 0 && text) {
            this.onIncomingText(senderIds, text);
          }
        }
      });
    } catch (err: unknown) {
      if (myGen !== this.generation) return;
      const msg = err instanceof Error ? err.message : 'Error al iniciar Evolution';
      this.onStatus({
        status: 'DISCONNECTED',
        error: msg,
        message: `Error: ${msg} · Reintentando automáticamente...`
      });
      if (!this.stopped && !this.isLoggingOut) {
        this.reconnectTimer = setTimeout(() => {
          void this.start();
        }, 5000);
      }
    }
  }

  public async logout(): Promise<void> {
    if (this.logoutInFlight) return this.logoutInFlight;

    const run = (async () => {
      this.generation++;
      this.isLoggingOut = true;
      this.pendingFreshPairing = true;
      this.consecutiveFailures = 0;
      this.badSessionRetries = 0;
      const wasReady = this.ready;
      this.ready = false;
      this.ownLid = null;
      this.selfMediaBuffer = [];
      this.resolveReadyWaiters(false);

      if (this.reconnectTimer) {
        clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }

      this.onStatus({
        status: 'CONNECTING',
        message: 'Reiniciando sesión y generando nuevo QR...'
      });

      const prevSock = this.sock;
      this.sock = null;

      try {
        await this.leadIndexStore?.detachAccount();
        if (prevSock) {
          if (wasReady) {
            await Promise.race([
              prevSock.logout().catch(() => {}),
              new Promise<void>((resolve) => setTimeout(resolve, 2500))
            ]);
          }
          try {
            prevSock.end(undefined);
          } catch {
            // ignore close error
          }
        }
      } finally {
        await fs.rm(this.authDir, { recursive: true, force: true }).catch(() => {});
        this.isLoggingOut = false;
        this.logoutInFlight = null;
        if (!this.stopped) {
          void this.start();
        }
      }
    })();

    this.logoutInFlight = run;
    return run;
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.generation++;
    this.ready = false;
    this.ownLid = null;
    this.selfMediaBuffer = [];
    this.resolveReadyWaiters(false);
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    await this.leadIndexStore?.detachAccount();
    if (this.sock) {
      try {
        this.sock.end(undefined);
      } catch {
        // ignore close error
      }
      this.sock = null;
    }
  }

  public async isRegisteredUser(recipient: string, signal?: AbortSignal): Promise<RegistrationCheckResult> {
    if (signal?.aborted) return { exists: false, verified: false };
    const trimmed = (recipient || '').trim();
    if (isLidRecipient(trimmed)) {
      const cleanLid = stripJidDevice(trimmed).toLowerCase();
      const userPart = cleanLid.slice(0, cleanLid.indexOf('@'));
      if (!userPart) return { exists: false, verified: true };
      if (!this.sock || !this.ready) return { exists: true, verified: false, jid: cleanLid };
      return {
        exists: true,
        verified: true,
        jid: cleanLid
      };
    }

    const clean = trimmed.replace(/\D/g, '');
    if (!clean || clean.length < 7) return { exists: false, verified: true };
    if (!this.sock || !this.ready) {
      await this.waitUntilReady(15_000, signal);
    }
    if (!this.sock || !this.ready) return { exists: false, verified: false };

    try {
      const results = await this.sock.onWhatsApp(clean);
      const first = Array.isArray(results) ? results[0] : undefined;
      if (first) {
        return {
          exists: Boolean(first.exists),
          verified: true,
          jid: first.jid
        };
      }
      return { exists: false, verified: true };
    } catch {
      return { exists: false, verified: false };
    }
  }

  private async simulateHumanTyping(jid: string, textLength: number, signal?: AbortSignal): Promise<boolean> {
    if (!this.sock) return false;
    try {
      await this.sock.presenceSubscribe(jid).catch(() => {});
      await this.sock.sendPresenceUpdate('available', jid).catch(() => {});

      const charMs = 95 + Math.floor(Math.random() * 45);
      const typingMs = Math.max(2000, Math.min(textLength * charMs, 20000)) + Math.floor(Math.random() * 1500);
      const chunkMs = 9000;
      let remaining = typingMs;

      while (remaining > 0) {
        if (signal?.aborted) {
          await this.sock.sendPresenceUpdate('paused', jid).catch(() => {});
          return false;
        }
        await this.sock.sendPresenceUpdate('composing', jid).catch(() => {});
        const slice = Math.min(chunkMs, remaining);
        const ok = await interruptibleSleep(slice, signal);
        if (!ok) {
          await this.sock.sendPresenceUpdate('paused', jid).catch(() => {});
          return false;
        }
        remaining -= slice;
      }

      await this.sock.sendPresenceUpdate('paused', jid).catch(() => {});
      return true;
    } catch {
      return !signal?.aborted;
    }
  }

  public async sendTextMessage(
    recipient: string,
    text: string,
    signal?: AbortSignal,
    resolvedJid?: string
  ): Promise<SendResult> {
    const start = Date.now();
    if (!this.sock || !this.ready) {
      const recovered = await this.waitUntilReady(20_000, signal);
      if (!recovered || !this.sock || !this.ready) {
        return {
          success: false,
          error: 'Sesión de WhatsApp reconectando (espera agotada)',
          statusCode: this.stopped || this.isLoggingOut ? 401 : 503,
          latencyMs: Date.now() - start
        };
      }
    }

    const jid = resolvedJid || this.toJid(recipient);
    const typingOk = await this.simulateHumanTyping(jid, text.length, signal);
    if (!typingOk) {
      return { success: false, error: 'Envío cancelado', latencyMs: Date.now() - start };
    }
    if (!this.sock || !this.ready) {
      const recovered = await this.waitUntilReady(12_000, signal);
      if (!recovered || !this.sock || !this.ready) {
        return {
          success: false,
          error: 'Sesión de WhatsApp desconectada temporalmente durante el envío',
          statusCode: this.stopped || this.isLoggingOut ? 401 : 503,
          latencyMs: Date.now() - start
        };
      }
    }

    try {
      const sent = await this.sock.sendMessage(jid, { text });
      return {
        success: true,
        messageId: sent?.key?.id || `msg_${Date.now()}`,
        latencyMs: Date.now() - start
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error enviando mensaje';
      return {
        success: false,
        error: msg,
        latencyMs: Date.now() - start
      };
    }
  }

  public async sendMediaBuffer(
    recipient: string,
    buffer: Buffer,
    filename: string,
    caption?: string,
    signal?: AbortSignal,
    mediaType: 'image' | 'video' = 'image',
    mimeType = 'image/jpeg',
    resolvedJid?: string
  ): Promise<SendResult> {
    const start = Date.now();
    if (!this.sock || !this.ready) {
      const recovered = await this.waitUntilReady(20_000, signal);
      if (!recovered || !this.sock || !this.ready) {
        return {
          success: false,
          error: 'Sesión de WhatsApp reconectando (espera agotada)',
          statusCode: this.stopped || this.isLoggingOut ? 401 : 503,
          latencyMs: Date.now() - start
        };
      }
    }

    const jid = resolvedJid || this.toJid(recipient);
    const typingOk = await this.simulateHumanTyping(jid, (caption || '').length + 20, signal);
    if (!typingOk) {
      return { success: false, error: 'Envío cancelado', latencyMs: Date.now() - start };
    }
    if (!this.sock || !this.ready) {
      const recovered = await this.waitUntilReady(12_000, signal);
      if (!recovered || !this.sock || !this.ready) {
        return {
          success: false,
          error: 'Sesión de WhatsApp desconectada temporalmente durante el envío',
          statusCode: this.stopped || this.isLoggingOut ? 401 : 503,
          latencyMs: Date.now() - start
        };
      }
    }

    try {
      const content =
        mediaType === 'video'
          ? { video: buffer, caption: caption || '', mimetype: mimeType, fileName: filename }
          : { image: buffer, caption: caption || '', mimetype: mimeType, fileName: filename };

      const sent = await this.sock.sendMessage(jid, content);
      return {
        success: true,
        messageId: sent?.key?.id || `med_${Date.now()}`,
        latencyMs: Date.now() - start
      };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error enviando archivo multimedia';
      return {
        success: false,
        error: msg,
        latencyMs: Date.now() - start
      };
    }
  }

  public async sendSelfReport(text: string): Promise<boolean> {
    const ownJid = this.getOwnJid();
    if (!this.sock || !this.ready || !ownJid) return false;
    try {
      await this.sock.sendMessage(ownJid, { text });
      return true;
    } catch {
      return false;
    }
  }

  private isSelfChatJid(rawJid?: string | null): boolean {
    if (!rawJid) return false;
    const clean = stripJidDevice(rawJid).toLowerCase();
    if (!clean) return false;
    const credsLidRaw = (this.sock?.authState?.creds?.me as { lid?: string } | undefined)?.lid || null;
    const credsLid = credsLidRaw ? stripJidDevice(credsLidRaw).toLowerCase() : null;
    const ownDigits = this.getConnectedPhone();

    if (isLidRecipient(clean)) {
      if (this.ownLid && clean === this.ownLid) return true;
      if (credsLid && clean === credsLid) return true;
      if (ownDigits && this.leadIndexStore) {
        const mappedPhone = this.leadIndexStore.resolveKnownPhoneForLid(clean);
        if (mappedPhone && mappedPhone === ownDigits) return true;
      }
      return false;
    }

    if (ownDigits) {
      const digits = normalizeJidPhoneDigits(clean);
      if (digits && digits === ownDigits) return true;
    }
    return false;
  }

  private recordSelfChatMedia(messages: WAMessage[]) {
    for (const msg of messages) {
      if (!msg.key?.fromMe) continue;
      const remote = msg.key.remoteJid || '';
      const remoteAlt = (msg.key as { remoteJidAlt?: string }).remoteJidAlt || '';
      if (!this.isSelfChatJid(remote) && !this.isSelfChatJid(remoteAlt)) continue;

      const content = unwrapMessageContent(msg.message);
      if (!content) continue;

      const img = content.imageMessage as
        | { mimetype?: string | null; fileLength?: unknown; jpegThumbnail?: Uint8Array | null }
        | undefined;
      const vid = (content.videoMessage || content.ptvMessage) as
        | { mimetype?: string | null; fileLength?: unknown; jpegThumbnail?: Uint8Array | null }
        | undefined;
      const docWrap = (content.documentWithCaptionMessage as { message?: { documentMessage?: Record<string, unknown> } } | undefined)
        ?.message?.documentMessage;
      const doc = (content.documentMessage || docWrap) as
        | { mimetype?: string | null; fileLength?: unknown; jpegThumbnail?: Uint8Array | null }
        | undefined;

      const docMime = doc?.mimetype || '';
      const isDocImg = Boolean(doc && docMime.startsWith('image/'));
      const isDocVid = Boolean(doc && docMime.startsWith('video/'));

      if (!img && !vid && !isDocImg && !isDocVid) continue;

      const mediaObj = vid || img || doc!;
      const mediaType: 'image' | 'video' = vid || isDocVid ? 'video' : 'image';
      const mimeType = mediaObj.mimetype || (mediaType === 'video' ? 'video/mp4' : 'image/jpeg');
      const extFromMime = mimeType.split('/')[1]?.split(';')[0]?.replace(/[^a-z0-9]/gi, '').toLowerCase() || '';
      const ext = extFromMime === 'jpeg' ? 'jpg' : extFromMime || (mediaType === 'video' ? 'mp4' : 'jpg');
      const rawLen = mediaObj.fileLength;
      const sizeBytes =
        typeof rawLen === 'number'
          ? rawLen
          : typeof rawLen === 'object' && rawLen && typeof (rawLen as { toNumber?: () => number }).toNumber === 'function'
            ? (rawLen as { toNumber: () => number }).toNumber()
            : undefined;
      const msgTs = normalizeTimestampMs(msg.messageTimestamp) || Date.now();
      const messageId = msg.key.id || `self_${Date.now()}`;

      if (this.selfMediaBuffer.some((e) => e.messageId === messageId)) continue;

      const entry: SelfMediaEntry = {
        msg,
        receivedAtMs: Math.max(msgTs, Date.now()),
        messageId,
        mediaType,
        mimeType,
        ext,
        sizeBytes,
        jpegThumbnail: mediaObj.jpegThumbnail || null
      };

      this.selfMediaBuffer.push(entry);
      if (this.selfMediaBuffer.length > MAX_SELF_MEDIA_BUFFER) {
        this.selfMediaBuffer.shift();
      }

      if (this.selfMediaWaiters.length > 0) {
        const waiters = this.selfMediaWaiters.splice(0, this.selfMediaWaiters.length);
        for (const resolve of waiters) {
          resolve(entry);
        }
      }
    }
  }

  public async captureLatestSelfMedia(_sinceMs: number, waitMs = 12000): Promise<CapturedSelfMedia | null> {
    if (!this.sock || !this.ready || !this.downloadMediaMessageFn) {
      throw new Error('WhatsApp no está conectado en la PC.');
    }

    // Aceptar cualquier multimedia enviado al chat propio en los últimos 10 min (evita desfase horario móvil vs PC)
    const threshold = Date.now() - 10 * 60 * 1000;
    let candidate = [...this.selfMediaBuffer]
      .reverse()
      .find((entry) => entry.receivedAtMs >= threshold);

    if (!candidate && waitMs > 0) {
      candidate = await new Promise<SelfMediaEntry | undefined>((resolve) => {
        const onEntry = (entry: SelfMediaEntry) => {
          if (entry.receivedAtMs >= threshold) {
            clearTimeout(timer);
            resolve(entry);
          }
        };
        const timer = setTimeout(() => {
          this.selfMediaWaiters = this.selfMediaWaiters.filter((w) => w !== onEntry);
          resolve(undefined);
        }, waitMs);
        this.selfMediaWaiters.push(onEntry);
      });
    }

    if (!candidate) {
      return null;
    }

    if (candidate.sizeBytes && candidate.sizeBytes > MAX_SELF_MEDIA_DOWNLOAD_BYTES) {
      throw new Error('El archivo enviado supera el límite de 25 MB.');
    }

    const stream = await this.downloadMediaMessageFn(
      candidate.msg,
      'stream',
      {},
      {
        reuploadRequest: this.sock.updateMediaMessage,
        logger: this.logger
      }
    );

    const chunks: Buffer[] = [];
    let totalBytes = 0;
    for await (const chunk of stream as AsyncIterable<Buffer | Uint8Array>) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_SELF_MEDIA_DOWNLOAD_BYTES) {
        throw new Error('El archivo descargado supera el límite de 25 MB.');
      }
      chunks.push(buf);
    }

    const buffer = Buffer.concat(chunks);
    let thumbnailDataUrl = '';
    if (candidate.mediaType === 'image') {
      try {
        thumbnailDataUrl = await this.imageProcessor.generateThumbnailDataUrl(buffer, 320);
      } catch {
        thumbnailDataUrl = '';
      }
    } else if (candidate.jpegThumbnail && candidate.jpegThumbnail.length > 0) {
      const thumbBuf = Buffer.from(candidate.jpegThumbnail);
      thumbnailDataUrl = `data:image/jpeg;base64,${thumbBuf.toString('base64')}`;
    }

    const prefix = candidate.mediaType === 'video' ? 'VID' : 'IMG';
    const fileName = `SELF_${prefix}_${Date.now()}.${candidate.ext}`;
    return {
      buffer,
      mediaType: candidate.mediaType,
      mimeType: candidate.mimeType,
      ext: candidate.ext,
      fileName,
      sizeBytes: buffer.length,
      thumbnailDataUrl,
      messageId: candidate.messageId,
      capturedAt: Date.now()
    };
  }
}

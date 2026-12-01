import fs from 'fs/promises';
import path from 'path';
import qrcode from 'qrcode';
import pino from 'pino';
import { interruptibleSleep } from '../services/delaysEngine';
import { extractTextFromWAMessage, type HistorySetInput, type HistoryStatusInput, type LeadIndexStore } from '../services/leadIndexStore';
import { isLidRecipient, normalizeJidPhoneDigits, stripJidDevice } from '../../shared/phoneUtils';
import type { ITransportService, RegistrationCheckResult, SendResult } from './ITransportService';

export interface EvolutionConnectionPayload {
  status: 'DISCONNECTED' | 'CONNECTING' | 'READY';
  qr?: string;
  phone?: string;
  name?: string;
  error?: string;
  message?: string;
}

type BaileysModule = typeof import('@whiskeysockets/baileys');
type WASocketType = ReturnType<BaileysModule['default']>;

export class EmbeddedEvolutionService implements ITransportService {
  private authDir: string;
  private sock: WASocketType | null = null;
  private ready = false;
  private stopped = false;
  private starting = false;
  private isLoggingOut = false;
  private hadCredsBeforeStart = false;
  private pendingFreshPairing = false;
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
    if (this.starting || this.stopped) return;
    this.starting = true;
    this.ready = false;

    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }

    try {
      this.onStatus({ status: 'CONNECTING', message: 'Iniciando motor Evolution...' });
      await fs.mkdir(this.authDir, { recursive: true });

      try {
        await fs.access(path.join(this.authDir, 'creds.json'));
        this.hadCredsBeforeStart = true;
      } catch {
        this.hadCredsBeforeStart = false;
        this.pendingFreshPairing = true;
      }

      const baileys = await import('@whiskeysockets/baileys');
      const makeWASocket = baileys.default || baileys.makeWASocket;
      const { useMultiFileAuthState, fetchLatestBaileysVersion, DisconnectReason, Browsers } = baileys;

      const { state, saveCreds } = await useMultiFileAuthState(this.authDir);
      let version: [number, number, number] | undefined;
      try {
        const latest = await fetchLatestBaileysVersion();
        version = latest.version;
      } catch {
        version = undefined;
      }

      const logger = pino({ level: 'silent' });

      if (this.stopped || this.isLoggingOut) return;

      const sock = makeWASocket({
        ...(version ? { version } : {}),
        auth: state,
        logger,
        printQRInTerminal: false,
        browser: Browsers.windows('Desktop'),
        syncFullHistory: true,
        shouldSyncHistoryMessage: () => true,
        markOnlineOnConnect: false,
        generateHighQualityLinkPreview: false
      });

      this.sock = sock;

      sock.ev.on('creds.update', saveCreds);

      sock.ev.on('messaging-history.set', (payload) => {
        if (this.sock !== sock) return;
        this.leadIndexStore?.ingestHistorySet(payload as unknown as HistorySetInput);
      });

      sock.ev.on('messaging-history.status', (statusPayload) => {
        if (this.sock !== sock) return;
        this.leadIndexStore?.ingestHistoryStatus(statusPayload as unknown as HistoryStatusInput);
      });

      sock.ev.on('contacts.upsert', (contacts) => {
        if (this.sock !== sock) return;
        this.leadIndexStore?.ingestContactsUpsert(contacts);
      });

      sock.ev.on('contacts.update', (contacts) => {
        if (this.sock !== sock) return;
        this.leadIndexStore?.ingestContactsUpdate(contacts);
      });

      sock.ev.on('lid-mapping.update', (mapping) => {
        if (this.sock !== sock) return;
        this.leadIndexStore?.ingestLidMappings([mapping]);
      });

      sock.ev.on('connection.update', async (update) => {
        if (this.sock !== sock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          this.ready = false;
          this.hadCredsBeforeStart = false;
          this.pendingFreshPairing = true;
          try {
            const qrDataUrl = await qrcode.toDataURL(qr, { width: 280, margin: 1 });
            if (this.sock !== sock) return;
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
          const phone = this.getConnectedPhone();
          const name = sock.user?.name || '';
          const ownLid = (sock.user as { lid?: string } | undefined)?.lid || null;
          const isLegacySession = this.hadCredsBeforeStart && !this.pendingFreshPairing;
          this.pendingFreshPairing = false;
          if (phone && this.leadIndexStore) {
            void this.leadIndexStore.attachAccount(phone, isLegacySession, ownLid);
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
          if (this.isLoggingOut) return;

          const errObj = lastDisconnect?.error as { output?: { statusCode?: number } } | undefined;
          const statusCode = errObj?.output?.statusCode;
          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          const isRestartRequired = statusCode === DisconnectReason.restartRequired;

          if (this.stopped) {
            this.onStatus({ status: 'DISCONNECTED', message: 'Motor detenido' });
            return;
          }

          if (isLoggedOut) {
            this.pendingFreshPairing = true;
            this.onStatus({ status: 'CONNECTING', message: 'Sesión cerrada. Generando nuevo QR...' });
            await this.leadIndexStore?.detachAccount();
            await fs.rm(this.authDir, { recursive: true, force: true }).catch(() => {});
            if (this.stopped || this.isLoggingOut || this.sock !== sock) return;
            this.sock = null;
            this.reconnectTimer = setTimeout(() => {
              void this.start();
            }, 1000);
          } else {
            this.onStatus({ status: 'CONNECTING', message: 'Reconectando sesión de WhatsApp...' });
            this.sock = null;
            this.reconnectTimer = setTimeout(() => {
              void this.start();
            }, isRestartRequired ? 500 : 3000);
          }
        }
      });

      sock.ev.on('messages.upsert', ({ messages, type }) => {
        if (this.sock !== sock) return;
        this.leadIndexStore?.ingestMessagesUpsert(messages);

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
      const msg = err instanceof Error ? err.message : 'Error al iniciar Evolution';
      this.onStatus({ status: 'DISCONNECTED', error: msg, message: `Error: ${msg}` });
      if (!this.stopped && !this.isLoggingOut) {
        this.reconnectTimer = setTimeout(() => {
          void this.start();
        }, 5000);
      }
    } finally {
      this.starting = false;
    }
  }

  public async logout(): Promise<void> {
    this.isLoggingOut = true;
    this.pendingFreshPairing = true;
    this.ready = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    try {
      await this.leadIndexStore?.detachAccount();
      if (this.sock) {
        await this.sock.logout().catch(() => {});
        this.sock.end(undefined);
      }
    } finally {
      this.sock = null;
      await fs.rm(this.authDir, { recursive: true, force: true }).catch(() => {});
      this.isLoggingOut = false;
      if (!this.stopped) {
        await this.start();
      }
    }
  }

  public async stop(): Promise<void> {
    this.stopped = true;
    this.ready = false;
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
      return { success: false, error: 'Sesión de WhatsApp no conectada', statusCode: 401, latencyMs: 0 };
    }

    const jid = resolvedJid || this.toJid(recipient);
    const typingOk = await this.simulateHumanTyping(jid, text.length, signal);
    if (!typingOk) {
      return { success: false, error: 'Envío cancelado', latencyMs: Date.now() - start };
    }
    if (!this.sock || !this.ready) {
      return { success: false, error: 'Sesión de WhatsApp desconectada durante el envío', statusCode: 401, latencyMs: Date.now() - start };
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
      return { success: false, error: 'Sesión de WhatsApp no conectada', statusCode: 401, latencyMs: 0 };
    }

    const jid = resolvedJid || this.toJid(recipient);
    const typingOk = await this.simulateHumanTyping(jid, (caption || '').length + 20, signal);
    if (!typingOk) {
      return { success: false, error: 'Envío cancelado', latencyMs: Date.now() - start };
    }
    if (!this.sock || !this.ready) {
      return { success: false, error: 'Sesión de WhatsApp desconectada durante el envío', statusCode: 401, latencyMs: Date.now() - start };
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
}

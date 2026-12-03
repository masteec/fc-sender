import fs from 'fs/promises';
import path from 'path';
import type { Contact, LIDMapping, WAMessage } from '@whiskeysockets/baileys';
import type { LeadSyncStatus } from '../../shared/leadTypes';
import { isLidRecipient, normalizeJidPhoneDigits, stripJidDevice } from '../../shared/phoneUtils';

export interface IndexedMessage {
  id: string;
  jid: string;
  altJid?: string;
  fromMe: boolean;
  tsMs: number;
  text: string;
}

export interface IndexedContact {
  savedName?: string;
  pushName?: string;
  verifiedName?: string;
}

interface PersistedIndexState {
  version: number;
  accountPhone: string;
  historySyncEnabledAt?: string;
  historySyncRequestedAt?: string;
  contacts: Record<string, IndexedContact>;
  lidToPhone: Record<string, string>;
  phoneToLid: Record<string, string>;
}

export interface HistorySetInput {
  chats?: Array<{ id?: string | null; name?: string | null }>;
  contacts?: Contact[];
  messages?: WAMessage[];
  progress?: number | null;
  isLatest?: boolean;
  syncType?: number | null;
  lidPnMappings?: LIDMapping[];
}

export interface HistoryStatusInput {
  syncType?: number | null;
  status: 'complete' | 'paused';
  explicit?: boolean;
}

const MAX_TEXT_LENGTH = 1000;
const FLUSH_INTERVAL_MS = 300;
const SYNC_IDLE_TIMEOUT_MS = 25000;
const MAX_PENDING_OPS = 1000;

function isSafeAccountPhone(phone: string): boolean {
  return /^\d{6,20}$/.test(phone);
}

export function normalizeTimestampMs(raw: unknown): number {
  if (raw == null) return 0;
  let num = 0;
  if (typeof raw === 'number') {
    num = raw;
  } else if (typeof raw === 'bigint') {
    num = Number(raw);
  } else if (typeof raw === 'string') {
    num = Number(raw);
  } else if (typeof raw === 'object') {
    const obj = raw as { toNumber?: () => number; low?: number; high?: number };
    if (typeof obj.toNumber === 'function') {
      num = obj.toNumber();
    } else if (typeof obj.low === 'number') {
      num = (obj.high || 0) * 4294967296 + (obj.low >>> 0);
    }
  }
  if (!Number.isFinite(num) || num <= 0) return 0;
  return num < 1e12 ? Math.round(num * 1000) : Math.round(num);
}

export function isExcludedChatJid(
  rawJid: string,
  ownPhoneDigits?: string | null,
  ownLidJid?: string | null
): boolean {
  const jid = stripJidDevice(rawJid || '').toLowerCase();
  if (!jid) return true;
  if (
    jid.endsWith('@g.us') ||
    jid === 'status@broadcast' ||
    jid.endsWith('@broadcast') ||
    jid.endsWith('@newsletter') ||
    jid.endsWith('@bot') ||
    jid === '0@s.whatsapp.net' ||
    jid === '0@c.us' ||
    jid === 'server@c.us' ||
    jid === '13135550002@c.us' ||
    jid === '13135550002@s.whatsapp.net'
  ) {
    return true;
  }
  if (ownLidJid && isLidRecipient(jid) && jid === stripJidDevice(ownLidJid).toLowerCase()) {
    return true;
  }
  if (ownPhoneDigits && !isLidRecipient(jid)) {
    const userPart = jid.split('@')[0]?.replace(/\D/g, '') || '';
    if (userPart && userPart === ownPhoneDigits) {
      return true;
    }
  }
  return false;
}

export function unwrapMessageContent(rawMsg: unknown): Record<string, unknown> | null {
  let current = rawMsg as Record<string, unknown> | null | undefined;
  let guard = 0;
  while (current && typeof current === 'object' && guard < 8) {
    guard++;
    const ephemeral = current.ephemeralMessage as { message?: Record<string, unknown> } | undefined;
    if (ephemeral?.message) {
      current = ephemeral.message;
      continue;
    }
    const viewOnce = current.viewOnceMessage as { message?: Record<string, unknown> } | undefined;
    if (viewOnce?.message) {
      current = viewOnce.message;
      continue;
    }
    const viewOnceV2 = current.viewOnceMessageV2 as { message?: Record<string, unknown> } | undefined;
    if (viewOnceV2?.message) {
      current = viewOnceV2.message;
      continue;
    }
    const viewOnceV2Ext = current.viewOnceMessageV2Extension as { message?: Record<string, unknown> } | undefined;
    if (viewOnceV2Ext?.message) {
      current = viewOnceV2Ext.message;
      continue;
    }
    const docCaption = current.documentWithCaptionMessage as { message?: Record<string, unknown> } | undefined;
    if (docCaption?.message) {
      current = docCaption.message;
      continue;
    }
    const edited = current.editedMessage as { message?: Record<string, unknown> } | undefined;
    if (edited?.message) {
      current = edited.message;
      continue;
    }
    const protocolEdited = (current.protocolMessage as { editedMessage?: Record<string, unknown> } | undefined)?.editedMessage;
    if (protocolEdited) {
      current = protocolEdited;
      continue;
    }
    break;
  }
  return current && typeof current === 'object' ? current : null;
}

export function extractTextFromWAMessage(msg: WAMessage): string | null {
  const content = unwrapMessageContent(msg?.message);
  if (!content) return null;

  // Evaluar primero contenido textual/multimedia (un mensaje legítimo puede traer senderKeyDistributionMessage junto al texto)
  const ext = content.extendedTextMessage as { text?: string } | undefined;
  const img = content.imageMessage as { caption?: string } | undefined;
  const vid = content.videoMessage as { caption?: string } | undefined;
  const doc = content.documentMessage as { caption?: string } | undefined;
  const btn = content.buttonsResponseMessage as { selectedDisplayText?: string } | undefined;
  const list = content.listResponseMessage as { title?: string; description?: string; singleSelectReply?: { selectedRowId?: string } } | undefined;
  const tpl = content.templateButtonReplyMessage as { selectedDisplayText?: string } | undefined;
  const interactive = content.interactiveResponseMessage as { body?: { text?: string } } | undefined;

  const candidate =
    (typeof content.conversation === 'string' ? content.conversation : '') ||
    ext?.text ||
    img?.caption ||
    vid?.caption ||
    doc?.caption ||
    btn?.selectedDisplayText ||
    list?.title ||
    list?.description ||
    tpl?.selectedDisplayText ||
    interactive?.body?.text ||
    '';

  const trimmed = candidate.trim();
  if (trimmed) {
    return trimmed.length > MAX_TEXT_LENGTH ? trimmed.slice(0, MAX_TEXT_LENGTH) : trimmed;
  }

  if (
    content.imageMessage ||
    content.videoMessage ||
    content.audioMessage ||
    content.documentMessage ||
    content.stickerMessage ||
    content.contactMessage ||
    content.locationMessage
  ) {
    return '';
  }

  return null;
}

async function retryWindowsFs<T>(op: () => Promise<T>): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      return await op();
    } catch (err: unknown) {
      lastErr = err;
      const code = (err as { code?: string })?.code;
      if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
        await new Promise((r) => setTimeout(r, 40 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${Date.now()}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(payload), 'utf-8');
  try {
    await retryWindowsFs(() => fs.rename(tmpPath, filePath));
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function makeSeenKey(jid: string, fromMe: boolean, id: string): string {
  return `${jid}|${fromMe ? '1' : '0'}|${id}`;
}

export class LeadIndexStore {
  private storageDir: string;
  private onSyncStatus?: (status: LeadSyncStatus) => void;

  private accountPhone: string | null = null;
  private ownLidJid: string | null = null;
  private accountDir: string | null = null;
  private stateFilePath: string | null = null;
  private messagesFilePath: string | null = null;

  private epoch = 0;
  private isAttaching = false;
  private pendingOps: Array<() => void> = [];
  private writeChain: Promise<void> = Promise.resolve();

  private state: PersistedIndexState | null = null;
  private seenIds: Set<string> = new Set();
  private chatKeys: Set<string> = new Set();
  private pendingMessageLines: string[] = [];
  private stateDirty = false;
  private flushTimer: NodeJS.Timeout | null = null;
  private syncIdleTimer: NodeJS.Timeout | null = null;

  private syncStatus: LeadSyncStatus = {
    phase: 'disconnected',
    percent: 0,
    chatsIndexed: 0,
    messagesIndexed: 0,
    message: 'WhatsApp desconectado'
  };

  constructor(storageDir: string, onSyncStatus?: (status: LeadSyncStatus) => void) {
    this.storageDir = storageDir;
    this.onSyncStatus = onSyncStatus;
  }

  public getSyncStatus(): LeadSyncStatus {
    return { ...this.syncStatus };
  }

  private emitSyncStatus() {
    if (this.onSyncStatus) {
      this.onSyncStatus({ ...this.syncStatus });
    }
  }

  private scheduleFlush() {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      void this.flush();
    }, FLUSH_INTERVAL_MS);
  }

  private resetSyncIdleTimer() {
    if (this.syncIdleTimer) {
      clearTimeout(this.syncIdleTimer);
      this.syncIdleTimer = null;
    }
    if (this.syncStatus.phase !== 'syncing') return;
    const expectedEpoch = this.epoch;
    this.syncIdleTimer = setTimeout(() => {
      this.syncIdleTimer = null;
      if (this.epoch !== expectedEpoch || this.syncStatus.phase !== 'syncing') return;
      if (this.state && !this.state.historySyncEnabledAt) {
        this.state.historySyncEnabledAt = new Date().toISOString();
        this.stateDirty = true;
        this.scheduleFlush();
      }
      this.syncStatus = {
        ...this.syncStatus,
        phase: 'ready',
        percent: 100,
        chatsIndexed: this.chatKeys.size,
        messagesIndexed: this.seenIds.size,
        historySyncEnabledAt: this.state?.historySyncEnabledAt,
        message: `Índice listo (${this.chatKeys.size} chats · ${this.seenIds.size} mensajes)`
      };
      this.emitSyncStatus();
    }, SYNC_IDLE_TIMEOUT_MS);
  }

  public async attachAccount(
    accountPhone: string,
    hadLegacyCredsBeforeStart: boolean,
    ownLidJid?: string | null
  ): Promise<void> {
    const cleanPhone = (accountPhone || '').replace(/\D/g, '');
    if (!isSafeAccountPhone(cleanPhone)) return;

    if (this.accountPhone === cleanPhone && this.state && !this.isAttaching) {
      if (ownLidJid) this.ownLidJid = stripJidDevice(ownLidJid).toLowerCase();
      return;
    }

    const myEpoch = ++this.epoch;
    this.isAttaching = true;

    try {
      await this.enqueueWrite(async () => {
        if (this.epoch !== myEpoch) return;
        await this.flushInternal();
        this.clearTimers();

        this.accountPhone = cleanPhone;
        this.ownLidJid = ownLidJid ? stripJidDevice(ownLidJid).toLowerCase() : null;
        this.accountDir = path.join(this.storageDir, 'lead_index', cleanPhone);
        this.stateFilePath = path.join(this.accountDir, 'state.json');
        this.messagesFilePath = path.join(this.accountDir, 'messages.jsonl');
        this.seenIds.clear();
        this.chatKeys.clear();
        this.pendingMessageLines = [];
        this.stateDirty = false;

        await fs.mkdir(this.accountDir, { recursive: true });

        let loadedState: PersistedIndexState | null = null;
        try {
          const raw = await fs.readFile(this.stateFilePath, 'utf-8');
          const parsed = JSON.parse(raw) as PersistedIndexState;
          if (parsed && typeof parsed === 'object') {
            loadedState = {
              version: 1,
              accountPhone: cleanPhone,
              historySyncEnabledAt: parsed.historySyncEnabledAt,
              historySyncRequestedAt: parsed.historySyncRequestedAt,
              contacts: parsed.contacts || {},
              lidToPhone: parsed.lidToPhone || {},
              phoneToLid: parsed.phoneToLid || {}
            };
          }
        } catch {
          loadedState = null;
        }

        if (!loadedState) {
          loadedState = {
            version: 1,
            accountPhone: cleanPhone,
            historySyncRequestedAt: hadLegacyCredsBeforeStart ? undefined : new Date().toISOString(),
            contacts: {},
            lidToPhone: {},
            phoneToLid: {}
          };
          this.stateDirty = true;
        } else if (!hadLegacyCredsBeforeStart && !loadedState.historySyncRequestedAt) {
          loadedState.historySyncRequestedAt = new Date().toISOString();
          this.stateDirty = true;
        }

        if (this.epoch !== myEpoch) return;
        this.state = loadedState;

        try {
          const rawLines = await fs.readFile(this.messagesFilePath, 'utf-8');
          for (const line of rawLines.split('\n')) {
            const trimmed = line.trim();
            if (!trimmed) continue;
            try {
              const msg = JSON.parse(trimmed) as IndexedMessage;
              if (msg?.id && msg?.jid) {
                this.seenIds.add(makeSeenKey(msg.jid, Boolean(msg.fromMe), msg.id));
                this.chatKeys.add(msg.jid);
              }
            } catch {
              // Ignorar línea JSONL truncada
            }
          }
        } catch {
          // Primer arranque sin messages.jsonl
        }

        if (this.epoch !== myEpoch) return;

        if (this.state.historySyncEnabledAt) {
          this.syncStatus = {
            phase: 'ready',
            accountPhone: cleanPhone,
            percent: 100,
            chatsIndexed: this.chatKeys.size,
            messagesIndexed: this.seenIds.size,
            historySyncEnabledAt: this.state.historySyncEnabledAt,
            message: `Índice listo (${this.chatKeys.size} chats · ${this.seenIds.size} mensajes)`
          };
        } else if (hadLegacyCredsBeforeStart && !this.state.historySyncRequestedAt) {
          this.syncStatus = {
            phase: 'legacy_needs_rescan',
            accountPhone: cleanPhone,
            percent: 0,
            chatsIndexed: this.chatKeys.size,
            messagesIndexed: this.seenIds.size,
            message: 'Sesión previa sin historial completo. Puedes buscar en mensajes nuevos o revincular para traer historial anterior.'
          };
        } else {
          this.syncStatus = {
            phase: 'syncing',
            accountPhone: cleanPhone,
            percent: 5,
            chatsIndexed: this.chatKeys.size,
            messagesIndexed: this.seenIds.size,
            message: 'Sincronizando historial inicial desde WhatsApp...'
          };
          this.resetSyncIdleTimer();
        }

        if (this.stateDirty) {
          await this.flushInternal();
        }
      });
    } finally {
      if (this.epoch === myEpoch) {
        this.isAttaching = false;
      }
    }

    if (this.epoch !== myEpoch) return;
    const queued = this.pendingOps.splice(0);
    for (const op of queued) {
      op();
    }
    this.emitSyncStatus();
  }

  public async detachAccount(): Promise<void> {
    this.epoch++;
    this.isAttaching = false;
    this.pendingOps = [];
    this.clearTimers();

    await this.enqueueWrite(async () => {
      await this.flushInternal();
      this.accountPhone = null;
      this.ownLidJid = null;
      this.accountDir = null;
      this.stateFilePath = null;
      this.messagesFilePath = null;
      this.state = null;
      this.seenIds.clear();
      this.chatKeys.clear();
      this.pendingMessageLines = [];
      this.stateDirty = false;
      this.syncStatus = {
        phase: 'disconnected',
        percent: 0,
        chatsIndexed: 0,
        messagesIndexed: 0,
        message: 'WhatsApp desconectado'
      };
    });
    this.emitSyncStatus();
  }

  public async flush(): Promise<void> {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    await this.enqueueWrite(async () => {
      await this.flushInternal();
    });
  }

  private clearTimers() {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.syncIdleTimer) {
      clearTimeout(this.syncIdleTimer);
      this.syncIdleTimer = null;
    }
  }

  private enqueueWrite(task: () => Promise<void>): Promise<void> {
    this.writeChain = this.writeChain
      .catch(() => {})
      .then(task)
      .catch((err) => {
        console.error('[LeadIndexStore] Error en operación de disco:', err);
      });
    return this.writeChain;
  }

  private async flushInternal(): Promise<void> {
    if (!this.state || !this.stateFilePath || !this.messagesFilePath) return;

    if (this.pendingMessageLines.length > 0) {
      const linesSnapshot = this.pendingMessageLines.slice();
      const chunk = `${linesSnapshot.join('\n')}\n`;
      this.pendingMessageLines = [];
      try {
        await fs.mkdir(path.dirname(this.messagesFilePath), { recursive: true });
        await retryWindowsFs(() => fs.appendFile(this.messagesFilePath!, chunk, 'utf-8'));
      } catch (err) {
        this.pendingMessageLines = linesSnapshot.concat(this.pendingMessageLines);
        throw err;
      }
    }

    if (this.stateDirty) {
      const stateSnapshot = this.state;
      this.stateDirty = false;
      try {
        await atomicWriteJson(this.stateFilePath, stateSnapshot);
      } catch (err) {
        this.stateDirty = true;
        throw err;
      }
    }
  }

  private runOrQueue(op: () => void) {
    if (this.isAttaching || !this.state) {
      if (this.pendingOps.length < MAX_PENDING_OPS) {
        this.pendingOps.push(op);
      }
      return;
    }
    op();
  }

  public ingestLidMappings(input: LIDMapping | LIDMapping[]) {
    const list = Array.isArray(input) ? input : [input];
    this.runOrQueue(() => {
      let changed = false;
      for (const item of list) {
        if (!item?.lid || !item?.pn) continue;
        if (this.recordLidPhoneMapping(item.lid, item.pn)) {
          changed = true;
        }
      }
      if (changed) {
        this.stateDirty = true;
        this.scheduleFlush();
      }
    });
  }

  private recordLidPhoneMapping(rawLid: string, rawPn: string): boolean {
    if (!this.state) return false;
    const lid = stripJidDevice(rawLid).toLowerCase();
    if (!isLidRecipient(lid)) return false;
    const phoneDigits = normalizeJidPhoneDigits(rawPn);
    if (!phoneDigits) return false;

    let changed = false;
    if (this.state.lidToPhone[lid] !== phoneDigits) {
      this.state.lidToPhone[lid] = phoneDigits;
      changed = true;
    }
    if (this.state.phoneToLid[phoneDigits] !== lid) {
      this.state.phoneToLid[phoneDigits] = lid;
      changed = true;
    }
    return changed;
  }

  public ingestContactsUpsert(contacts: Contact[]) {
    this.runOrQueue(() => {
      if (!this.state) return;
      let changed = false;
      for (const contact of contacts) {
        if (this.mergeContact(contact, false, true)) changed = true;
      }
      if (changed) {
        this.stateDirty = true;
        this.scheduleFlush();
      }
    });
  }

  public ingestContactsUpdate(contacts: Partial<Contact>[]) {
    this.runOrQueue(() => {
      if (!this.state) return;
      let changed = false;
      for (const contact of contacts) {
        if (this.mergeContact(contact, true, true)) changed = true;
      }
      if (changed) {
        this.stateDirty = true;
        this.scheduleFlush();
      }
    });
  }

  private mergeContact(contact: Partial<Contact>, isPartialUpdate: boolean, trustSavedName: boolean): boolean {
    if (!this.state) return false;
    const rawId = contact.id || contact.lid || contact.phoneNumber;
    if (!rawId || isExcludedChatJid(rawId, this.accountPhone, this.ownLidJid)) return false;

    let changed = false;
    const contactLid = contact.lid
      ? stripJidDevice(contact.lid).toLowerCase()
      : isLidRecipient(rawId)
      ? stripJidDevice(rawId).toLowerCase()
      : '';
    const contactPn = contact.phoneNumber
      ? stripJidDevice(contact.phoneNumber)
      : !isLidRecipient(rawId)
      ? stripJidDevice(rawId)
      : '';

    if (contactLid && contactPn) {
      if (this.recordLidPhoneMapping(contactLid, contactPn)) changed = true;
    }

    const keysToUpdate: string[] = [];
    if (contactPn) {
      const digits = normalizeJidPhoneDigits(contactPn);
      if (digits) keysToUpdate.push(digits);
    }
    if (contactLid && isLidRecipient(contactLid)) {
      keysToUpdate.push(contactLid);
    }

    for (const key of keysToUpdate) {
      const existing: IndexedContact = this.state.contacts[key] || {};
      const next: IndexedContact = { ...existing };

      if (trustSavedName) {
        if (contact.name !== undefined) {
          const cleanName = (contact.name || '').trim();
          next.savedName = cleanName || undefined;
        } else if (!isPartialUpdate && existing.savedName === undefined) {
          next.savedName = undefined;
        }
      } else if (contact.name !== undefined) {
        // En messaging-history.set, Baileys llena contact.name con chat.displayName/username (incluyendo Business no agendados)
        const cleanFallback = (contact.name || '').trim();
        if (cleanFallback && !next.pushName && !next.savedName) {
          next.pushName = cleanFallback;
        }
      }

      if (contact.notify !== undefined) {
        const cleanNotify = (contact.notify || '').trim();
        if (cleanNotify) next.pushName = cleanNotify;
      }

      if (contact.verifiedName !== undefined) {
        const cleanVerified = (contact.verifiedName || '').trim();
        if (cleanVerified) next.verifiedName = cleanVerified;
      }

      if (
        next.savedName !== existing.savedName ||
        next.pushName !== existing.pushName ||
        next.verifiedName !== existing.verifiedName
      ) {
        this.state.contacts[key] = next;
        changed = true;
      }
    }
    return changed;
  }

  public ingestMessagesUpsert(messages: WAMessage[]) {
    this.runOrQueue(() => {
      if (!this.state) return;
      let addedCount = 0;

      for (const msg of messages) {
        if (this.indexSingleMessage(msg)) {
          addedCount++;
        }
      }

      if (addedCount > 0 || this.stateDirty) {
        this.scheduleFlush();
      }
      if (addedCount > 0) {
        this.syncStatus = {
          ...this.syncStatus,
          chatsIndexed: this.chatKeys.size,
          messagesIndexed: this.seenIds.size
        };
        this.emitSyncStatus();
      }
    });
  }

  private indexSingleMessage(msg: WAMessage): boolean {
    if (!this.state || !msg?.key) return false;
    const rawRemote = msg.key.remoteJid || '';
    if (!rawRemote || isExcludedChatJid(rawRemote, this.accountPhone, this.ownLidJid)) return false;

    const cleanJid = stripJidDevice(rawRemote).toLowerCase();
    const rawAlt = (msg.key as { remoteJidAlt?: string }).remoteJidAlt || '';
    const cleanAlt = rawAlt ? stripJidDevice(rawAlt).toLowerCase() : '';

    if (cleanAlt) {
      if (isLidRecipient(cleanJid) && !isLidRecipient(cleanAlt)) {
        if (this.recordLidPhoneMapping(cleanJid, cleanAlt)) this.stateDirty = true;
      } else if (!isLidRecipient(cleanJid) && isLidRecipient(cleanAlt)) {
        if (this.recordLidPhoneMapping(cleanAlt, cleanJid)) this.stateDirty = true;
      }
    }

    const pushName = (msg.pushName || '').trim();
    if (pushName && !msg.key.fromMe) {
      const contactKey = isLidRecipient(cleanJid) ? cleanJid : normalizeJidPhoneDigits(cleanJid);
      if (contactKey) {
        const cur = this.state.contacts[contactKey] || {};
        if (cur.pushName !== pushName) {
          this.state.contacts[contactKey] = { ...cur, pushName };
          this.stateDirty = true;
        }
      }
    }

    const text = extractTextFromWAMessage(msg);
    if (text === null) return false;

    const tsMs = normalizeTimestampMs(msg.messageTimestamp) || Date.now();
    const msgId = msg.key.id || `${cleanJid}:${tsMs}:${msg.key.fromMe ? '1' : '0'}`;
    const seenKey = makeSeenKey(cleanJid, Boolean(msg.key.fromMe), msgId);
    if (this.seenIds.has(seenKey)) return false;

    const record: IndexedMessage = {
      id: msgId,
      jid: cleanJid,
      ...(cleanAlt ? { altJid: cleanAlt } : {}),
      fromMe: Boolean(msg.key.fromMe),
      tsMs,
      text
    };

    this.seenIds.add(seenKey);
    this.chatKeys.add(cleanJid);
    this.pendingMessageLines.push(JSON.stringify(record));
    return true;
  }

  public ingestHistorySet(payload: HistorySetInput) {
    this.runOrQueue(() => {
      if (!this.state) return;

      if (Array.isArray(payload.lidPnMappings)) {
        for (const mapping of payload.lidPnMappings) {
          if (mapping?.lid && mapping?.pn) {
            if (this.recordLidPhoneMapping(mapping.lid, mapping.pn)) {
              this.stateDirty = true;
            }
          }
        }
      }

      if (Array.isArray(payload.contacts)) {
        for (const c of payload.contacts) {
          if (this.mergeContact(c, false, false)) {
            this.stateDirty = true;
          }
        }
      }

      if (Array.isArray(payload.messages)) {
        for (const m of payload.messages) {
          this.indexSingleMessage(m);
        }
      }

      if (!this.state.historySyncEnabledAt) {
        this.state.historySyncEnabledAt = new Date().toISOString();
        this.stateDirty = true;
      }

      // Nota Baileys v7: payload.isLatest es true en el PRIMER chunk (INITIAL_BOOTSTRAP), NO en el último.
      const rawProgress = typeof payload.progress === 'number' && Number.isFinite(payload.progress)
        ? Math.max(0, Math.min(100, Math.round(payload.progress)))
        : null;
      const isFullComplete = payload.syncType === 3 && rawProgress === 100;
      const computedPercent = isFullComplete
        ? 100
        : rawProgress !== null
        ? Math.max(this.syncStatus.phase === 'syncing' ? this.syncStatus.percent : 0, Math.min(99, rawProgress))
        : Math.min(95, Math.max(this.syncStatus.phase === 'syncing' ? this.syncStatus.percent : 10, 15));

      this.syncStatus = {
        phase: isFullComplete ? 'ready' : 'syncing',
        accountPhone: this.accountPhone || undefined,
        percent: isFullComplete ? 100 : computedPercent,
        chatsIndexed: this.chatKeys.size,
        messagesIndexed: this.seenIds.size,
        historySyncEnabledAt: this.state.historySyncEnabledAt,
        message: isFullComplete
          ? `Índice listo (${this.chatKeys.size} chats · ${this.seenIds.size} mensajes)`
          : `Sincronizando historial (${this.chatKeys.size} chats · ${this.seenIds.size} mensajes)...`
      };

      if (isFullComplete) {
        if (this.syncIdleTimer) {
          clearTimeout(this.syncIdleTimer);
          this.syncIdleTimer = null;
        }
      } else {
        this.resetSyncIdleTimer();
      }

      this.scheduleFlush();
      this.emitSyncStatus();
    });
  }

  public ingestHistoryStatus(payload: HistoryStatusInput) {
    this.runOrQueue(() => {
      if (!this.state) return;
      // En Baileys v7, INITIAL_BOOTSTRAP (syncType=0) emite status:'complete', explicit:true al inicio.
      // Solo FULL (syncType=3) con status:'complete' marca cierre definitivo; en fases previas reiniciamos timer de inactividad.
      if (payload.status === 'complete' && payload.syncType === 3) {
        if (!this.state.historySyncEnabledAt) {
          this.state.historySyncEnabledAt = new Date().toISOString();
          this.stateDirty = true;
          this.scheduleFlush();
        }
        if (this.syncIdleTimer) {
          clearTimeout(this.syncIdleTimer);
          this.syncIdleTimer = null;
        }
        this.syncStatus = {
          ...this.syncStatus,
          phase: 'ready',
          percent: 100,
          chatsIndexed: this.chatKeys.size,
          messagesIndexed: this.seenIds.size,
          historySyncEnabledAt: this.state.historySyncEnabledAt,
          message: `Índice listo (${this.chatKeys.size} chats · ${this.seenIds.size} mensajes)`
        };
        this.emitSyncStatus();
      } else {
        this.resetSyncIdleTimer();
      }
    });
  }

  public resolveKnownPhoneForLid(rawLid: string): string | null {
    if (!this.state) return null;
    const lid = stripJidDevice(rawLid).toLowerCase();
    return this.state.lidToPhone[lid] || null;
  }

  public resolveKnownLidForPhone(rawPhone: string): string | null {
    if (!this.state) return null;
    const digits = normalizeJidPhoneDigits(rawPhone);
    return digits ? this.state.phoneToLid[digits] || null : null;
  }

  public async readAllMessages(): Promise<IndexedMessage[]> {
    await this.flush();
    if (!this.messagesFilePath) return [];
    try {
      const raw = await fs.readFile(this.messagesFilePath, 'utf-8');
      const result: IndexedMessage[] = [];
      for (const line of raw.split('\n')) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        try {
          const parsed = JSON.parse(trimmed) as IndexedMessage;
          if (parsed && typeof parsed.jid === 'string' && typeof parsed.tsMs === 'number') {
            result.push(parsed);
          }
        } catch {
          // Ignorar líneas truncadas
        }
      }
      return result;
    } catch {
      return [];
    }
  }

  public getSnapshot(): {
    contacts: Record<string, IndexedContact>;
    lidToPhone: Record<string, string>;
    phoneToLid: Record<string, string>;
  } {
    if (!this.state) {
      return { contacts: {}, lidToPhone: {}, phoneToLid: {} };
    }
    return {
      contacts: { ...this.state.contacts },
      lidToPhone: { ...this.state.lidToPhone },
      phoneToLid: { ...this.state.phoneToLid }
    };
  }

  public cacheResolvedLidMapping(lidJid: string, phoneDigits: string) {
    if (!this.state) return;
    if (this.recordLidPhoneMapping(lidJid, phoneDigits)) {
      this.stateDirty = true;
      this.scheduleFlush();
    }
  }
}

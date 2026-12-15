import electron from 'electron';
import type { BrowserWindow } from 'electron';
import fs from 'fs/promises';
import path from 'path';
const { ipcMain, app, shell, dialog } = electron;

import { BulkSenderService, type SendTask, type BulkSenderConfig } from './bulkSender';
import { BlacklistManager } from './services/blacklistManager';
import { CampaignDraftStore, type CampaignDraftPatch } from './services/campaignDraftStore';
import { CompanionBridgeService } from './services/companionBridgeService';
import { CSVLogger } from './services/csvLogger';
import { ImageVariantProcessor } from './services/imageProcessor';
import { CampaignQueueStore } from './services/queueStore';
import { SettingsManager, type AppSettings } from './services/settingsManager';
import { LeadIndexStore } from './services/leadIndexStore';
import { LeadExtractorService } from './services/leadExtractorService';
import { EmbeddedEvolutionService, type EvolutionConnectionPayload } from './transport/EmbeddedEvolutionService';
import { formatRecipientLabel, isLidRecipient, normalizePhoneDigits, stripJidDevice } from '../shared/phoneUtils';
import type { ExtractedLead, LeadExcelExportResult, LeadExtractionFilter, LeadSyncStatus } from '../shared/leadTypes';
import type { CampaignDraftState, CampaignMediaMeta, CompanionPairingState } from '../shared/companionProtocol';

export class WhatsAppService {
  private window: BrowserWindow;
  private storageDir: string;
  private evolution: EmbeddedEvolutionService;
  private bulkSender: BulkSenderService;
  private blacklist: BlacklistManager;
  private queueStore: CampaignQueueStore;
  private settingsManager: SettingsManager;
  private leadIndexStore: LeadIndexStore;
  private leadExtractor: LeadExtractorService;
  private draftStore: CampaignDraftStore;
  private companionBridge: CompanionBridgeService;
  private imageProcessor = new ImageVariantProcessor();
  private mediaMutationChain: Promise<unknown> = Promise.resolve();
  private mediaMutationSeq = 0;
  private currentStatus: EvolutionConnectionPayload = {
    status: 'CONNECTING',
    message: 'Iniciando motor Evolution...'
  };
  private isStartingCampaign = false;

  constructor(window: BrowserWindow) {
    this.window = window;

    const userDataDir = app.getPath('userData');
    this.storageDir = path.join(userDataDir, 'sender_storage');
    const authDir = path.join(userDataDir, 'evolution_auth');

    this.blacklist = new BlacklistManager(this.storageDir);
    this.queueStore = new CampaignQueueStore(this.storageDir);
    this.settingsManager = new SettingsManager(this.storageDir);
    this.leadIndexStore = new LeadIndexStore(this.storageDir, (status) => this.emitLeadSyncStatus(status));

    this.blacklist.init().catch(console.error);
    this.queueStore.init().catch(console.error);
    this.settingsManager.init().catch(console.error);

    this.evolution = new EmbeddedEvolutionService(
      authDir,
      (payload) => this.emitStatus(payload),
      (senderIds, text) => {
        void this.handleIncomingMessage(senderIds, text);
      },
      this.leadIndexStore
    );

    this.leadExtractor = new LeadExtractorService(
      this.leadIndexStore,
      this.blacklist,
      (lidJid) => this.evolution.resolveLidToPhone(lidJid)
    );

    this.bulkSender = new BulkSenderService(
      this.window,
      this.evolution,
      this.blacklist,
      this.queueStore
    );

    this.draftStore = new CampaignDraftStore(
      this.storageDir,
      () => this.isCampaignActive(),
      (draft) => this.emitDraftUpdated(draft)
    );
    this.draftStore.init().catch(console.error);

    this.companionBridge = new CompanionBridgeService({
      storageDir: this.storageDir,
      draftStore: this.draftStore,
      getWhatsAppStatus: () => ({
        status: this.currentStatus.status,
        phone: this.currentStatus.phone
      }),
      getBulkSnapshot: () => this.bulkSender.getLiveSnapshot(),
      getLeadSyncStatus: () => this.leadIndexStore.getSyncStatus(),
      startCampaignFromDraft: () => this.startCampaignFromDraft(),
      pauseCampaign: () => this.pauseCampaign(),
      resumeCampaign: () => this.resumeCampaign(),
      stopCampaign: () => this.stopCampaign(),
      captureSelfMedia: (sinceMs, waitMs) => this.evolution.captureLatestSelfMedia(sinceMs, waitMs),
      extractLeads: async (filter) => {
        if (!this.evolution.isReady()) {
          return {
            ok: false,
            error: 'Conecta tu cuenta de WhatsApp en la PC antes de extraer leads.',
            leads: [],
            totalFound: 0,
            phoneCount: 0,
            lidOnlyCount: 0,
            excludedSavedCount: 0,
            excludedBlacklistedCount: 0
          };
        }
        await this.blacklist.init();
        return this.leadExtractor.extractLeads(filter);
      },
      onPairingStatusChange: (status) => this.emitCompanionStatus(status)
    });

    this.bulkSender.setObserver({
      onLiveChange: () => {
        this.companionBridge.notifyLiveStateChanged();
      }
    });

    this.initializeIPC();
  }

  public isCampaignActive(): boolean {
    return this.isStartingCampaign || this.bulkSender.isActive();
  }

  private emitStatus(payload: EvolutionConnectionPayload) {
    this.currentStatus = payload;
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send('whatsapp-status', payload);
    }
    this.companionBridge?.notifyLiveStateChanged();
  }

  private emitLeadSyncStatus(status: LeadSyncStatus) {
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send('leads-sync-status', status);
    }
    this.companionBridge?.notifyLiveStateChanged();
  }

  private emitDraftUpdated(draft: CampaignDraftState) {
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send('draft-updated', draft);
    }
    this.companionBridge?.notifyDraftChanged(draft);
  }

  private emitCompanionStatus(status: CompanionPairingState) {
    if (this.window && !this.window.isDestroyed()) {
      this.window.webContents.send('companion-status-updated', status);
    }
  }

  private async startCampaignFromDraft(): Promise<{ ok: boolean; error?: string }> {
    if (this.isCampaignActive()) {
      return { ok: false, error: 'Ya hay una campaña en ejecución o en pausa.' };
    }
    if (!this.evolution.isReady()) {
      return { ok: false, error: 'WhatsApp no está conectado en la PC.' };
    }
    const draft = await this.draftStore.init();
    if (!draft.contacts.length) {
      return { ok: false, error: 'Agrega al menos un contacto antes de iniciar.' };
    }
    if (!draft.messageText.trim() && !draft.media.hasMedia) {
      return { ok: false, error: 'Escribe un mensaje o adjunta un archivo multimedia.' };
    }

    this.isStartingCampaign = true;
    try {
      const settings = await this.settingsManager.init();
      const tasks: SendTask[] = draft.contacts.map((c) => ({
        number: c.phone,
        text: draft.messageText
      }));
      const config: BulkSenderConfig = {
        minDelay: draft.minDelay,
        maxDelay: draft.maxDelay,
        ...(draft.media.hasMedia && draft.media.localPath
          ? {
              sharedMediaPath: draft.media.localPath,
              sharedMediaType: draft.media.mediaType,
              sharedMediaExt: draft.media.ext
            }
          : {})
      };
      void this.bulkSender.addTasks(tasks, config, settings);
      return { ok: true };
    } finally {
      this.isStartingCampaign = false;
    }
  }

  private pauseCampaign(): { ok: boolean; error?: string } {
    const ok = this.bulkSender.pause();
    return ok ? { ok: true } : { ok: false, error: 'No hay una campaña activa para pausar.' };
  }

  private resumeCampaign(): { ok: boolean; error?: string } {
    const ok = this.bulkSender.resumeFromPause();
    return ok ? { ok: true } : { ok: false, error: 'La campaña no está en pausa.' };
  }

  private stopCampaign(): { ok: boolean; error?: string } {
    this.bulkSender.stop();
    return { ok: true };
  }

  private async handleIncomingMessage(senderIds: string[], text: string) {
    if (!this.blacklist.isOptOutKeyword(text)) return;

    const targets = new Set<string>();
    for (const rawId of senderIds) {
      if (!rawId) continue;
      targets.add(rawId);
      if (isLidRecipient(rawId)) {
        const mappedPhone =
          this.leadIndexStore.resolveKnownPhoneForLid(rawId) ||
          (await this.evolution.resolveLidToPhone(rawId));
        if (mappedPhone) {
          targets.add(mappedPhone);
          this.leadIndexStore.cacheResolvedLidMapping(rawId, mappedPhone);
        }
      } else {
        const mappedLid = this.leadIndexStore.resolveKnownLidForPhone(rawId);
        if (mappedLid) targets.add(mappedLid);
      }
    }

    let primaryAdded: { phone: string } | null = null;
    for (const target of targets) {
      if (this.blacklist.isBlacklisted(target)) continue;
      const added = await this.blacklist.add(target, `Baja automática ("${text.slice(0, 30)}")`);
      if (added && !primaryAdded) {
        primaryAdded = added;
      }
    }

    if (primaryAdded && this.window && !this.window.isDestroyed()) {
      this.window.webContents.send('bulk-log', {
        msg: `[OPT-OUT AUTOMÁTICO] ${formatRecipientLabel(primaryAdded.phone)} respondió "${text.slice(0, 30)}" y fue añadido a exclusiones.`,
        type: 'warn'
      });
      this.window.webContents.send('blacklist-updated');
    }
  }

  private async verifyPhoneNumber(rawPhone: string): Promise<{
    phone: string;
    valid: boolean;
    verified: boolean;
    blacklisted: boolean;
  }> {
    await this.blacklist.init();

    if (isLidRecipient(rawPhone)) {
      const cleanLid = stripJidDevice(rawPhone).toLowerCase();
      const userPart = cleanLid.slice(0, cleanLid.indexOf('@'));
      if (!userPart) {
        return { phone: cleanLid, valid: false, verified: true, blacklisted: false };
      }
      const blacklisted = this.blacklist.isBlacklisted(cleanLid);
      return {
        phone: cleanLid,
        valid: !blacklisted,
        verified: this.evolution.isReady(),
        blacklisted
      };
    }

    const clean = normalizePhoneDigits(rawPhone) || (rawPhone || '').replace(/\D/g, '');
    if (!clean || clean.length < 7) {
      return { phone: `+${clean}`, valid: false, verified: true, blacklisted: false };
    }

    const blacklisted = this.blacklist.isBlacklisted(clean);
    if (!this.evolution.isReady()) {
      return { phone: `+${clean}`, valid: true, verified: false, blacklisted };
    }

    const res = await this.evolution.isRegisteredUser(clean);
    return {
      phone: `+${clean}`,
      valid: res.verified ? res.exists && !blacklisted : !blacklisted,
      verified: res.verified,
      blacklisted
    };
  }

  private initializeIPC() {
    const listeners = [
      'start-bulk-send',
      'stop-bulk-send',
      'pause-bulk-send',
      'resume-paused-send',
      'resume-bulk-send',
      'retry-failed-send',
      'get-whatsapp-status',
      'get-settings',
      'open-external'
    ];
    for (const ch of listeners) {
      ipcMain.removeAllListeners(ch);
    }

    const handlers = [
      'whatsapp-logout',
      'whatsapp-reconnect',
      'whatsapp-check-number',
      'whatsapp-check-batch',
      'save-settings-invoke',
      'queue-get-summary',
      'queue-clear',
      'blacklist-get-all',
      'blacklist-add',
      'blacklist-remove',
      'logs-open-folder',
      'reports-open-file',
      'leads-get-sync-status',
      'leads-extract',
      'leads-export-excel',
      'draft-get',
      'draft-patch',
      'draft-migrate',
      'draft-set-media-from-file',
      'companion-get-status',
      'companion-generate-code',
      'companion-revoke'
    ];
    for (const ch of handlers) {
      ipcMain.removeHandler(ch);
    }

    ipcMain.on('get-whatsapp-status', () => {
      if (this.window && !this.window.isDestroyed()) {
        this.window.webContents.send('whatsapp-status', this.currentStatus);
      }
    });

    ipcMain.handle('whatsapp-logout', async () => {
      if (this.isCampaignActive()) {
        return { ok: false, message: 'Detén la campaña antes de cerrar sesión.' };
      }
      await this.evolution.logout();
      return { ok: true };
    });

    ipcMain.handle('whatsapp-reconnect', () => {
      this.evolution.reconnectIfNeeded();
      return { ok: true };
    });

    ipcMain.handle('whatsapp-check-number', async (_event, phone: string) => {
      return this.verifyPhoneNumber(phone);
    });

    ipcMain.handle('whatsapp-check-batch', async (_event, phones: string[]) => {
      const results: Record<string, { valid: boolean; verified: boolean; blacklisted: boolean }> = {};
      const chunkSize = 4;
      for (let i = 0; i < phones.length; i += chunkSize) {
        const chunk = phones.slice(i, i + chunkSize);
        const settled = await Promise.all(
          chunk.map(async (p) => {
            const res = await this.verifyPhoneNumber(p);
            return [p, { valid: res.valid, verified: res.verified, blacklisted: res.blacklisted }] as const;
          })
        );
        for (const [p, val] of settled) {
          results[p] = val;
        }
      }
      return results;
    });

    ipcMain.on('get-settings', async () => {
      const settings = await this.settingsManager.init();
      if (this.window && !this.window.isDestroyed()) {
        this.window.webContents.send('app-settings-data', settings);
      }
    });

    ipcMain.handle('save-settings-invoke', async (_event, newSettings: Partial<AppSettings>) => {
      const updated = await this.settingsManager.saveSettings(newSettings);
      if (this.window && !this.window.isDestroyed()) {
        this.window.webContents.send('app-settings-data', updated);
      }
      return { settings: updated };
    });

    ipcMain.on('start-bulk-send', async (_event, tasks: SendTask[], config: BulkSenderConfig) => {
      if (this.isCampaignActive()) return;
      this.isStartingCampaign = true;
      try {
        const settings = await this.settingsManager.init();
        void this.bulkSender.addTasks(tasks, config, settings);
      } finally {
        this.isStartingCampaign = false;
      }
    });

    ipcMain.on('resume-bulk-send', async (_event, config: BulkSenderConfig) => {
      if (this.isCampaignActive()) return;
      this.isStartingCampaign = true;
      try {
        const settings = await this.settingsManager.init();
        void this.bulkSender.resumePending(config, settings);
      } finally {
        this.isStartingCampaign = false;
      }
    });

    ipcMain.on('retry-failed-send', async (_event, config: BulkSenderConfig) => {
      if (this.isCampaignActive()) return;
      this.isStartingCampaign = true;
      try {
        const settings = await this.settingsManager.init();
        await this.queueStore.init();
        await this.queueStore.retryFailed();
        void this.bulkSender.resumePending(config, settings);
      } finally {
        this.isStartingCampaign = false;
      }
    });

    ipcMain.on('stop-bulk-send', () => {
      this.bulkSender.stop();
    });

    ipcMain.on('pause-bulk-send', () => {
      this.bulkSender.pause();
    });

    ipcMain.on('resume-paused-send', () => {
      this.bulkSender.resumeFromPause();
    });

    ipcMain.handle('draft-get', async () => {
      return this.draftStore.init();
    });

    ipcMain.handle('draft-migrate', async (_event, patch: CampaignDraftPatch) => {
      return this.draftStore.migrateIfEmpty(patch);
    });

    ipcMain.handle('draft-patch', async (_event, patch: CampaignDraftPatch) => {
      return this.draftStore.patchDraft(patch, 'desktop');
    });

    ipcMain.handle(
      'draft-set-media-from-file',
      async (
        _event,
        input: {
          localPath: string;
          fileName: string;
          mediaType: 'image' | 'video';
          mimeType: string;
          ext: string;
          thumbnailDataUrl?: string;
        } | null
      ) => {
        const mySeq = ++this.mediaMutationSeq;
        const run = async () => {
          if (mySeq !== this.mediaMutationSeq) {
            return { ok: true, draft: await this.draftStore.init() };
          }
          if (!input) {
            return this.draftStore.clearMedia('desktop');
          }
          try {
            const stat = await fs.stat(input.localPath);
            if (mySeq !== this.mediaMutationSeq) {
              return { ok: true, draft: await this.draftStore.init() };
            }
            let thumbnailDataUrl = '';
            if (input.mediaType === 'image') {
              const buf = await fs.readFile(input.localPath);
              if (mySeq !== this.mediaMutationSeq) {
                return { ok: true, draft: await this.draftStore.init() };
              }
              thumbnailDataUrl = await this.imageProcessor.generateThumbnailDataUrl(buf, 320);
            } else if (
              typeof input.thumbnailDataUrl === 'string' &&
              input.thumbnailDataUrl.startsWith('data:image/') &&
              input.thumbnailDataUrl.length <= 60_000
            ) {
              thumbnailDataUrl = input.thumbnailDataUrl;
            }
            if (mySeq !== this.mediaMutationSeq) {
              return { ok: true, draft: await this.draftStore.init() };
            }
            const media: CampaignMediaMeta = {
              hasMedia: true,
              mediaType: input.mediaType,
              filename: input.fileName || path.basename(input.localPath),
              mimeType: input.mimeType || (input.mediaType === 'video' ? 'video/mp4' : 'image/jpeg'),
              ext: input.ext || (input.mediaType === 'video' ? 'mp4' : 'jpg'),
              sizeBytes: stat.size,
              localPath: input.localPath,
              thumbnailDataUrl,
              source: 'desktop'
            };
            return this.draftStore.setMedia(media, 'desktop');
          } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : 'No se pudo leer el archivo multimedia.';
            return { ok: false, reason: msg, draft: this.draftStore.getDraft() };
          }
        };

        const queued = this.mediaMutationChain.then(run, run);
        this.mediaMutationChain = queued.catch(() => {});
        return queued;
      }
    );

    ipcMain.handle('companion-get-status', () => {
      return this.companionBridge.getPairingStatus();
    });

    ipcMain.handle('companion-generate-code', async () => {
      return this.companionBridge.generateNewPairingCode();
    });

    ipcMain.handle('companion-revoke', async () => {
      return this.companionBridge.revokePairedPhone();
    });

    ipcMain.handle('queue-get-summary', async () => {
      await this.queueStore.init();
      const auditSent = await CSVLogger.readTodaySentContacts(this.storageDir, this.queueStore.getClearedAt());
      return this.queueStore.getSummary(auditSent);
    });

    ipcMain.handle('queue-clear', async () => {
      if (this.isCampaignActive()) {
        return this.queueStore.getSummary();
      }
      await this.queueStore.init();
      await this.queueStore.clear();
      return this.queueStore.getSummary();
    });

    ipcMain.handle('blacklist-get-all', async () => {
      await this.blacklist.init();
      return {
        entries: this.blacklist.getAll(),
        keywords: this.blacklist.getOptOutKeywords()
      };
    });

    ipcMain.handle('blacklist-add', async (_event, phone: string, reason?: string) => {
      return this.blacklist.add(phone, reason);
    });

    ipcMain.handle('blacklist-remove', async (_event, phone: string) => {
      await this.blacklist.remove(phone);
      return true;
    });

    ipcMain.handle('logs-open-folder', async () => {
      await shell.openPath(this.storageDir);
      return this.storageDir;
    });

    ipcMain.handle('reports-open-file', async (_event, filePath: string) => {
      if (filePath) {
        shell.showItemInFolder(filePath);
      }
      return true;
    });

    ipcMain.handle('leads-get-sync-status', () => {
      return this.leadIndexStore.getSyncStatus();
    });

    ipcMain.handle('leads-extract', async (_event, filter: LeadExtractionFilter) => {
      if (!this.evolution.isReady()) {
        return {
          ok: false,
          error: 'Conecta tu cuenta de WhatsApp antes de extraer leads.',
          leads: [],
          totalFound: 0,
          phoneCount: 0,
          lidOnlyCount: 0,
          excludedSavedCount: 0,
          excludedBlacklistedCount: 0
        };
      }
      await this.blacklist.init();
      return this.leadExtractor.extractLeads(filter);
    });

    ipcMain.handle('leads-export-excel', async (_event, leads: ExtractedLead[]): Promise<LeadExcelExportResult> => {
      const built = LeadExtractorService.buildLeadsExcelBuffer(leads || []);
      if (built.exportedCount === 0) {
        return {
          ok: false,
          exportedCount: 0,
          omittedLidCount: built.omittedLidCount,
          error: 'No hay leads con número telefónico resoluble para exportar.'
        };
      }

      const today = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      const defaultName = `Leads_WhatsApp_${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}.xlsx`;

      if (!this.window || this.window.isDestroyed()) {
        return {
          ok: false,
          canceled: true,
          exportedCount: 0,
          omittedLidCount: built.omittedLidCount
        };
      }

      const saveRes = await dialog.showSaveDialog(this.window, {
        title: 'Guardar base de leads en Excel',
        defaultPath: path.join(app.getPath('downloads'), defaultName),
        filters: [{ name: 'Excel (.xlsx)', extensions: ['xlsx'] }]
      });

      if (saveRes.canceled || !saveRes.filePath) {
        return {
          ok: false,
          canceled: true,
          exportedCount: 0,
          omittedLidCount: built.omittedLidCount
        };
      }

      try {
        await fs.writeFile(saveRes.filePath, built.buffer);
        shell.showItemInFolder(saveRes.filePath);
        return {
          ok: true,
          filePath: saveRes.filePath,
          exportedCount: built.exportedCount,
          omittedLidCount: built.omittedLidCount
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : 'No se pudo guardar el archivo Excel.';
        return {
          ok: false,
          exportedCount: 0,
          omittedLidCount: built.omittedLidCount,
          error: `Error al guardar archivo (verifica que no esté abierto): ${msg}`
        };
      }
    });

    ipcMain.on('open-external', (_event, rawUrl: string) => {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
          void shell.openExternal(parsed.toString());
        }
      } catch {
        // Ignorar URLs inválidas
      }
    });
  }

  public start() {
    void this.evolution.start();
    void this.companionBridge.start();
  }

  public async handleSystemSuspend() {
    await this.companionBridge.handleSystemSuspend();
  }

  public async handleSystemResume() {
    this.evolution.reconnectIfNeeded();
    await this.companionBridge.handleSystemResume();
  }

  public async stop() {
    this.bulkSender.dispose();
    await this.companionBridge.stop();
    await this.evolution.stop();
  }
}

import type {
  ActiveDelayState,
  BulkUpdateData,
  ContactItem,
  ContactValidationStatus,
  SpintaxTag
} from '../shared/campaignTypes';
import type {
  CampaignDraftState,
  CampaignMediaMeta,
  CompanionPairingState
} from '../shared/companionProtocol';
import type {
  ExtractedLead,
  LeadExcelExportResult,
  LeadExtractionFilter,
  LeadExtractionResult,
  LeadMessageDirection,
  LeadSyncPhase,
  LeadSyncStatus
} from '../shared/leadTypes';

export type {
  ActiveDelayState,
  BulkUpdateData,
  CampaignDraftState,
  CampaignMediaMeta,
  CompanionPairingState,
  ContactItem,
  ContactValidationStatus,
  ExtractedLead,
  LeadExcelExportResult,
  LeadExtractionFilter,
  LeadExtractionResult,
  LeadMessageDirection,
  LeadSyncPhase,
  LeadSyncStatus,
  SpintaxTag
};

export type NavTab = 'campaign' | 'logs' | 'blacklist' | 'protection' | 'remote' | 'updates';

export interface WhatsAppStatus {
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

export interface SendTask {
  number: string;
  text: string;
}

export interface SafetySettings {
  maxPerMinute: number;
  batchSize: number;
  restMinutes: number;
  includeOptOutFooter: boolean;
  optOutFooterText: string;
  checkRegisteredBeforeSend: boolean;
  circuitBreakerThreshold: number;
}

export interface AppSettingsData {
  safety: SafetySettings;
}

export interface BulkSenderConfig {
  batchSize?: number;
  restMinutes?: number;
  minDelay?: number;
  maxDelay?: number;
  sharedImageDataUrl?: string;
  sharedMediaPath?: string;
  sharedMediaType?: 'image' | 'video';
  sharedMediaExt?: string;
  preserveSent?: boolean;
}

export interface BulkFinishData {
  successCount: number;
  errorCount: number;
  skippedCount: number;
  timeStr: string;
  stoppedByUser: boolean;
  circuitBreakerTripped: boolean;
  reportExcelPath?: string;
}

export interface LogEntry {
  id: string;
  time: string;
  msg: string;
  type: 'info' | 'success' | 'error' | 'warn';
}

export interface ContactRecord {
  phone: string;
  text?: string;
  hasMedia?: boolean;
  status: 'pending' | 'sent' | 'failed' | 'skipped';
  sentAt?: string;
  error?: string;
}

export interface QueueSummary {
  total: number;
  pending: number;
  sent: number;
  failed: number;
  skipped: number;
  records: ContactRecord[];
  sentPhones?: string[];
}

export interface BlacklistEntry {
  phone: string;
  reason: string;
  addedAt: string;
}

export interface UpdaterStatus {
  state: 'idle' | 'checking' | 'available' | 'not-available' | 'downloading' | 'downloaded' | 'error' | 'dev-mode';
  version?: string;
  percent?: number;
  message?: string;
}

export interface ToastItem {
  id: string;
  title: string;
  message?: string;
  type: 'success' | 'error' | 'info' | 'warn';
}

export interface SheetImportPreview {
  fileName: string;
  headers: string[];
  rows: string[][];
  phoneColIndex: number;
}

declare global {
  interface Window {
    electronAPI: {
      getPathForFile: (file: File) => string;
      onWhatsAppStatus: (callback: (data: WhatsAppStatus) => void) => () => void;
      getWhatsAppStatus: () => void;
      logoutWhatsApp: () => Promise<{ ok: boolean; message?: string }>;
      reconnectWhatsApp: () => Promise<{ ok: boolean }>;
      checkWhatsAppNumber: (phone: string) => Promise<{
        phone: string;
        valid: boolean;
        verified: boolean;
        blacklisted: boolean;
      }>;
      checkWhatsAppBatch: (
        phones: string[]
      ) => Promise<Record<string, { valid: boolean; verified: boolean; blacklisted: boolean }>>;

      getSettings: () => void;
      saveSettings: (settings: Partial<AppSettingsData>) => Promise<{ settings: AppSettingsData }>;
      onAppSettingsData: (callback: (data: AppSettingsData) => void) => () => void;

      startBulkSend: (tasks: SendTask[], config: BulkSenderConfig) => void;
      resumeBulkSend: (config: BulkSenderConfig) => void;
      retryFailedSend: (config: BulkSenderConfig) => void;
      pauseBulkSend: () => void;
      resumePausedSend: () => void;
      stopBulkSend: () => void;
      getQueueSummary: () => Promise<QueueSummary>;
      clearQueue: () => Promise<QueueSummary>;

      getCampaignDraft: () => Promise<CampaignDraftState>;
      migrateCampaignDraft: (patch: {
        messageText?: string;
        contacts?: ContactItem[];
        minDelay?: number;
        maxDelay?: number;
        spintaxTags?: SpintaxTag[];
      }) => Promise<CampaignDraftState>;
      patchCampaignDraft: (patch: {
        messageText?: string;
        contacts?: ContactItem[];
        minDelay?: number;
        maxDelay?: number;
        spintaxTags?: SpintaxTag[];
        media?: CampaignMediaMeta;
      }) => Promise<{ ok: boolean; blocked?: boolean; reason?: string; draft: CampaignDraftState }>;
      setDraftMediaFromFile: (
        input: {
          localPath: string;
          fileName: string;
          mediaType: 'image' | 'video';
          mimeType: string;
          ext: string;
          thumbnailDataUrl?: string;
        } | null
      ) => Promise<{ ok: boolean; blocked?: boolean; reason?: string; draft: CampaignDraftState }>;
      onDraftUpdated: (callback: (draft: CampaignDraftState) => void) => () => void;

      getCompanionStatus: () => Promise<CompanionPairingState>;
      generateCompanionCode: () => Promise<{ ok: boolean; error?: string; status: CompanionPairingState }>;
      revokeCompanionPhone: () => Promise<{ ok: boolean; status: CompanionPairingState }>;
      onCompanionStatusUpdated: (callback: (status: CompanionPairingState) => void) => () => void;

      getBlacklist: () => Promise<{ entries: BlacklistEntry[]; keywords: string[] }>;
      addToBlacklist: (phone: string, reason?: string) => Promise<BlacklistEntry | null>;
      removeFromBlacklist: (phone: string) => Promise<boolean>;
      onBlacklistUpdated: (callback: () => void) => () => void;

      openLogsFolder: () => Promise<string>;
      openReportFile: (filePath: string) => Promise<boolean>;
      openExternal: (url: string) => void;

      getAppVersion: () => Promise<string>;
      getUpdaterStatus: () => Promise<UpdaterStatus>;
      checkForUpdates: () => Promise<UpdaterStatus | { ok: boolean }>;
      installUpdate: () => Promise<{ blocked: boolean; message?: string }>;
      onUpdaterStatus: (callback: (data: UpdaterStatus) => void) => () => void;

      onBulkSenderUpdate: (callback: (data: BulkUpdateData) => void) => () => void;
      onBulkSenderProgress: (
        callback: (data: {
          status: 'success' | 'error' | 'skipped';
          number: string;
          error?: string;
          latencyMs?: number;
        }) => void
      ) => () => void;
      onBulkSenderDelay: (callback: (data: ActiveDelayState) => void) => () => void;
      onBulkSenderLog: (
        callback: (data: { msg: string; type: 'info' | 'success' | 'error' | 'warn' }) => void
      ) => () => void;
      onBulkSenderFinish: (callback: (data: BulkFinishData) => void) => () => void;

      getLeadSyncStatus: () => Promise<LeadSyncStatus>;
      onLeadSyncStatus: (callback: (data: LeadSyncStatus) => void) => () => void;
      extractLeads: (filter: LeadExtractionFilter) => Promise<LeadExtractionResult>;
      exportLeadsExcel: (leads: ExtractedLead[]) => Promise<LeadExcelExportResult>;
    };
  }
}

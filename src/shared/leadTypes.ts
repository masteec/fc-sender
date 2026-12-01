export type LeadSyncPhase = 'disconnected' | 'legacy_needs_rescan' | 'syncing' | 'ready';

export interface LeadSyncStatus {
  phase: LeadSyncPhase;
  accountPhone?: string;
  percent: number;
  chatsIndexed: number;
  messagesIndexed: number;
  historySyncEnabledAt?: string;
  message: string;
}

export type LeadMessageDirection = 'received' | 'sent' | 'both';

export interface LeadExtractionFilter {
  dateMode: 'range' | 'all';
  startDate?: string; // YYYY-MM-DD (hora local)
  endDate?: string; // YYYY-MM-DD (hora local)
  keyword?: string;
  direction: LeadMessageDirection;
  includeSavedContacts: boolean;
}

export interface ExtractedLead {
  targetId: string; // dígitos normalizados o xxxx@lid
  isLid: boolean;
  phone?: string; // +digits cuando es resoluble
  lidJid?: string; // xxxx@lid si existe (incluso como alias)
  name: string;
  isSavedContact: boolean;
  dates: string[]; // DD/MM/YYYY únicas en hora local
  requirements: string[]; // hasta los primeros 5 mensajes recibidos recortados
  matchCount: number;
  lastActivityMs: number;
}

export interface LeadExtractionResult {
  ok: boolean;
  error?: string;
  leads: ExtractedLead[];
  totalFound: number;
  phoneCount: number;
  lidOnlyCount: number;
  excludedSavedCount: number;
  excludedBlacklistedCount: number;
}

export interface LeadExcelExportResult {
  ok: boolean;
  filePath?: string;
  exportedCount: number;
  omittedLidCount: number;
  canceled?: boolean;
  error?: string;
}

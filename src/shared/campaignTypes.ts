export type ContactValidationStatus = 'unknown' | 'checking' | 'valid' | 'invalid' | 'blacklisted';

export interface ContactItem {
  phone: string; // +digits o xxxx@lid
  localNumber?: string;
  countryDial?: string;
  name?: string;
  lidJid?: string;
  validation?: ContactValidationStatus;
}

export interface SpintaxTag {
  label: string;
  value: string;
}

export interface BulkUpdateData {
  queued: number;
  total: number;
  processed: number;
  successCount: number;
  errorCount: number;
  skippedCount: number;
  isSending: boolean;
  isPaused?: boolean;
  etaSeconds?: number;
}

export interface ActiveDelayState {
  delay: number;
  reason: string;
  etaSeconds?: number;
  startedAtMs?: number;
}

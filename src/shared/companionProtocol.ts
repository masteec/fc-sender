import type { ActiveDelayState, BulkUpdateData, ContactItem, SpintaxTag } from './campaignTypes';
import type { ExtractedLead, LeadExtractionFilter, LeadSyncPhase } from './leadTypes';

export const COMPANION_PROTOCOL_VERSION = 1;
export const PAIRING_TTL_MS = 180_000; // 3 minutos
export const PAIRING_ACK_GRACE_MS = 20_000; // 20 segundos antes de borrar /pairings/{code}
export const COMMAND_TTL_MS = 30_000; // 30 segundos
export const HEARTBEAT_INTERVAL_MS = 30_000; // 30 segundos
export const OFFLINE_THRESHOLD_MS = 75_000; // 75 segundos
export const MAX_DIRECT_IMAGE_BYTES = 1_100_000; // 1.1 MB binario (~1.5 MB base64)
export const MAX_SELF_MEDIA_BYTES = 25 * 1024 * 1024; // 25 MB tope descarga local Baileys
export const MAX_ACK_LEADS = 500;

export interface CampaignMediaMeta {
  hasMedia: boolean;
  mediaType?: 'image' | 'video';
  filename?: string;
  mimeType?: string;
  ext?: string;
  sizeBytes?: number;
  thumbnailDataUrl?: string; // < 25 KB JPEG base64
  localPath?: string; // Solo usado internamente en PC
  source?: 'desktop' | 'pwa-direct' | 'wa-self-chat';
}

export interface CampaignDraftState {
  rev: number;
  updatedBy?: 'desktop' | 'mobile';
  contacts: ContactItem[];
  messageText: string;
  spintaxTags: SpintaxTag[];
  minDelay: number;
  maxDelay: number;
  media: CampaignMediaMeta;
}

export interface CompanionDraftMeta {
  rev: number;
  contactsCount: number;
  messageText: string;
  spintaxTags: SpintaxTag[];
  minDelay: number;
  maxDelay: number;
  media: Omit<CampaignMediaMeta, 'localPath'>;
}

export interface CompanionLiveState {
  protocolVersion: number;
  appVersion: string;
  online: boolean;
  lastSeenAt: number;
  waStatus: 'DISCONNECTED' | 'CONNECTING' | 'READY';
  waPhone?: string;
  isSending: boolean;
  isPaused: boolean;
  progress: BulkUpdateData;
  activeDelay: ActiveDelayState | null;
  leadSyncPhase: LeadSyncPhase;
  draftRev: number;
  contactsCount: number;
}

export interface CompanionPairingState {
  configured: boolean;
  paired: boolean;
  pairedPhoneUid?: string;
  pairedDeviceLabel?: string;
  pairedAt?: string;
  activeCode?: string;
  activeCodeExpiresAt?: number;
  qrDataUrl?: string;
  pwaUrl: string;
  bridgeConnected: boolean;
  lastError?: string;
}

export interface SelfMediaCandidate {
  candidateId: string;
  mediaType: 'image' | 'video';
  filename: string;
  mimeType: string;
  sizeBytes: number;
  thumbnailDataUrl?: string;
  capturedAtMs: number;
}

export interface RemoteLeadExtractAckData {
  extractionId: string;
  totalFound: number;
  phoneCount: number;
  lidOnlyCount: number;
  excludedSavedCount: number;
  excludedBlacklistedCount: number;
  truncated: boolean;
  leads: ExtractedLead[];
}

export type CompanionCommandType =
  | 'start-campaign'
  | 'pause-campaign'
  | 'resume-campaign'
  | 'stop-campaign'
  | 'retry-failed'
  | 'update-draft'
  | 'add-contacts'
  | 'clear-contacts'
  | 'attach-uploaded-media'
  | 'clear-media'
  | 'extract-leads'
  | 'stage-extracted-leads'
  | 'capture-self-media'
  | 'confirm-self-media';

export interface CompanionCommandWire {
  commandId: string;
  type: CompanionCommandType;
  payloadJson?: string; // JSON serializado (validado <= 262144 chars en RTDB Rules)
  createdAt: number | { '.sv': 'timestamp' };
  ttlMs: number;
}

export interface CompanionCommandAck {
  commandId: string;
  status: 'accepted' | 'done' | 'rejected' | 'error';
  data?: unknown;
  error?: string;
  rev?: number;
  processedAt: number;
}

export interface UpdateDraftPayload {
  expectedRev?: number;
  messageText?: string;
  minDelay?: number;
  maxDelay?: number;
  spintaxTags?: SpintaxTag[];
}

export interface AddContactsPayload {
  contacts: ContactItem[];
}

export interface ExtractLeadsPayload {
  filter: LeadExtractionFilter;
}

export interface StageExtractedLeadsPayload {
  extractionId: string;
}

export interface CaptureSelfMediaPayload {
  sinceMs: number;
}

export interface ConfirmSelfMediaPayload {
  candidateId: string;
}

const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function generatePairingCode(): string {
  let raw = '';
  for (let i = 0; i < 8; i++) {
    const idx = Math.floor(Math.random() * PAIRING_ALPHABET.length);
    raw += PAIRING_ALPHABET[idx];
  }
  return `${raw.slice(0, 4)}-${raw.slice(4)}`;
}

export function normalizePairingCode(input: string): string | null {
  const clean = (input || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  if (clean.length !== 8) return null;
  for (const ch of clean) {
    if (!PAIRING_ALPHABET.includes(ch)) return null;
  }
  return `${clean.slice(0, 4)}-${clean.slice(4)}`;
}

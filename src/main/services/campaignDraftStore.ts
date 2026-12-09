import fs from 'fs/promises';
import path from 'path';
import type { ContactItem, SpintaxTag } from '../../shared/campaignTypes';
import type { CampaignDraftState, CampaignMediaMeta } from '../../shared/companionProtocol';
import { getLooseTargetId, isLidRecipient } from '../../shared/phoneUtils';

export interface CampaignDraftPatch {
  messageText?: string;
  contacts?: ContactItem[];
  minDelay?: number;
  maxDelay?: number;
  spintaxTags?: SpintaxTag[];
  media?: CampaignMediaMeta;
}

export interface CampaignDraftMutationResult {
  ok: boolean;
  blocked?: boolean;
  reason?: string;
  addedCount?: number;
  draft: CampaignDraftState;
}

const DEFAULT_SPINTAX_TAGS: SpintaxTag[] = [
  { label: 'Saludo', value: '{Hola|Buen día|Qué tal|Saludos}' },
  { label: 'Presentación', value: '{Te escribimos de|Somos de|Nos comunicamos desde}' },
  { label: 'CTA', value: '{¡Escríbenos!|Contáctanos hoy|Más información aquí}' }
];

const EMPTY_MEDIA: CampaignMediaMeta = { hasMedia: false };

function createEmptyDraft(): CampaignDraftState {
  return {
    rev: 0,
    updatedBy: 'desktop',
    messageText: '',
    contacts: [],
    minDelay: 30,
    maxDelay: 120,
    spintaxTags: DEFAULT_SPINTAX_TAGS.map((t) => ({ ...t })),
    media: { ...EMPTY_MEDIA }
  };
}

function sanitizeContact(raw: Partial<ContactItem>): ContactItem | null {
  const rawPhone = String(raw.phone || '').trim();
  const cleanId = getLooseTargetId(rawPhone);
  if (!cleanId) return null;
  const formattedPhone = isLidRecipient(cleanId) ? cleanId : `+${cleanId}`;
  return {
    phone: formattedPhone,
    ...(raw.localNumber ? { localNumber: raw.localNumber } : {}),
    ...(raw.countryDial ? { countryDial: raw.countryDial } : {}),
    ...(raw.name ? { name: raw.name } : {}),
    ...(raw.lidJid ? { lidJid: raw.lidJid } : {}),
    validation: raw.validation === 'checking' ? 'unknown' : raw.validation || 'unknown'
  };
}

function deduplicateContacts(list: ContactItem[]): ContactItem[] {
  const seen = new Set<string>();
  const unique: ContactItem[] = [];
  for (const item of list) {
    const sanitized = sanitizeContact(item);
    if (!sanitized) continue;
    const key = getLooseTargetId(sanitized.phone);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    unique.push(sanitized);
  }
  return unique;
}

export class CampaignDraftStore {
  private storageDir: string;
  private filePath: string;
  private draft: CampaignDraftState = createEmptyDraft();
  private initialized = false;
  private initPromise: Promise<CampaignDraftState> | null = null;
  private writeChain: Promise<void> = Promise.resolve();
  private isCampaignActive: () => boolean;
  private onChange?: (draft: CampaignDraftState) => void;

  constructor(
    storageDir: string,
    isCampaignActive: () => boolean,
    onChange?: (draft: CampaignDraftState) => void
  ) {
    this.storageDir = storageDir;
    this.filePath = path.join(storageDir, 'campaign_draft.json');
    this.isCampaignActive = isCampaignActive;
    this.onChange = onChange;
  }

  public async init(): Promise<CampaignDraftState> {
    if (this.initialized) return this.getDraft();
    if (this.initPromise) return this.initPromise;

    this.initPromise = (async () => {
      await fs.mkdir(this.storageDir, { recursive: true });
      try {
        const raw = await fs.readFile(this.filePath, 'utf-8');
        const parsed = JSON.parse(raw) as Partial<CampaignDraftState>;
        const contacts = Array.isArray(parsed.contacts) ? deduplicateContacts(parsed.contacts) : [];
        const minDelay = typeof parsed.minDelay === 'number' && parsed.minDelay >= 5 ? parsed.minDelay : 30;
        const maxDelay =
          typeof parsed.maxDelay === 'number' && parsed.maxDelay >= minDelay ? parsed.maxDelay : Math.max(minDelay, 120);
        const spintaxTags =
          Array.isArray(parsed.spintaxTags) && parsed.spintaxTags.length > 0
            ? parsed.spintaxTags.filter((t) => Boolean(t && t.label && t.value))
            : DEFAULT_SPINTAX_TAGS.map((t) => ({ ...t }));

        let media: CampaignMediaMeta = parsed.media?.hasMedia ? { ...parsed.media } : { ...EMPTY_MEDIA };
        if (media.hasMedia) {
          if (!media.localPath) {
            media = { ...EMPTY_MEDIA };
          } else {
            try {
              await fs.access(media.localPath);
            } catch {
              media = { ...EMPTY_MEDIA };
            }
          }
        }

        this.draft = {
          rev: typeof parsed.rev === 'number' && Number.isFinite(parsed.rev) ? parsed.rev : 0,
          updatedBy: parsed.updatedBy === 'mobile' ? 'mobile' : 'desktop',
          messageText: typeof parsed.messageText === 'string' ? parsed.messageText : '',
          contacts,
          minDelay,
          maxDelay,
          spintaxTags,
          media
        };
      } catch {
        this.draft = createEmptyDraft();
      }

      this.initialized = true;
      this.initPromise = null;
      return this.getDraft();
    })();

    return this.initPromise;
  }

  public getDraft(): CampaignDraftState {
    return {
      ...this.draft,
      contacts: this.draft.contacts.map((c) => ({ ...c })),
      spintaxTags: this.draft.spintaxTags.map((t) => ({ ...t })),
      media: { ...this.draft.media }
    };
  }

  private enqueuePersist(): Promise<void> {
    const snapshot = JSON.stringify(this.draft, null, 2);
    const task = async () => {
      await fs.mkdir(this.storageDir, { recursive: true });
      const tmpPath = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      await fs.writeFile(tmpPath, snapshot, 'utf-8');

      let lastErr: unknown;
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          await fs.rename(tmpPath, this.filePath);
          return;
        } catch (err: unknown) {
          lastErr = err;
          const code = (err as { code?: string })?.code;
          if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
            await new Promise((resolve) => setTimeout(resolve, 40 * (attempt + 1)));
            continue;
          }
          break;
        }
      }
      await fs.rm(tmpPath, { force: true }).catch(() => {});
      if (lastErr) throw lastErr;
    };

    this.writeChain = this.writeChain.then(task, task);
    return this.writeChain;
  }

  private emitChange() {
    if (this.onChange) {
      this.onChange(this.getDraft());
    }
  }

  public async migrateIfEmpty(patch: CampaignDraftPatch): Promise<CampaignDraftState> {
    await this.init();
    if (this.draft.rev > 0 || this.draft.messageText.trim() || this.draft.contacts.length > 0 || this.draft.media.hasMedia) {
      return this.getDraft();
    }
    const res = await this.patchDraft(patch, 'desktop');
    return res.draft;
  }

  public async patchDraft(
    patch: CampaignDraftPatch,
    source: 'desktop' | 'mobile',
    allowWhileActive = false
  ): Promise<CampaignDraftMutationResult> {
    await this.init();
    if (!allowWhileActive && this.isCampaignActive()) {
      return {
        ok: false,
        blocked: true,
        reason: 'No se puede modificar el borrador mientras hay una campaña activa o en pausa.',
        draft: this.getDraft()
      };
    }

    const next = this.getDraft();
    if (typeof patch.messageText === 'string') {
      next.messageText = patch.messageText;
    }
    if (Array.isArray(patch.contacts)) {
      next.contacts = deduplicateContacts(patch.contacts);
    }
    if (typeof patch.minDelay === 'number' && Number.isFinite(patch.minDelay)) {
      next.minDelay = Math.max(5, Math.min(3600, Math.round(patch.minDelay)));
    }
    if (typeof patch.maxDelay === 'number' && Number.isFinite(patch.maxDelay)) {
      next.maxDelay = Math.max(next.minDelay, Math.min(3600, Math.round(patch.maxDelay)));
    }
    if (Array.isArray(patch.spintaxTags)) {
      next.spintaxTags = patch.spintaxTags
        .filter((t) => Boolean(t && t.label && t.value))
        .map((t) => ({ label: String(t.label), value: String(t.value) }));
    }
    if (patch.media !== undefined) {
      next.media = patch.media.hasMedia ? { ...patch.media } : { ...EMPTY_MEDIA };
    }

    next.rev = this.draft.rev + 1;
    next.updatedBy = source;

    this.draft = next;
    await this.enqueuePersist();
    this.emitChange();
    return { ok: true, draft: this.getDraft() };
  }

  public async addContacts(
    items: Array<Partial<ContactItem>>,
    source: 'desktop' | 'mobile'
  ): Promise<CampaignDraftMutationResult> {
    await this.init();
    if (this.isCampaignActive()) {
      return {
        ok: false,
        blocked: true,
        reason: 'No se pueden agregar contactos mientras hay una campaña activa o en pausa.',
        addedCount: 0,
        draft: this.getDraft()
      };
    }

    const existingKeys = new Set(this.draft.contacts.map((c) => getLooseTargetId(c.phone)).filter(Boolean));
    const additions: ContactItem[] = [];
    for (const raw of items) {
      const sanitized = sanitizeContact(raw);
      if (!sanitized) continue;
      const key = getLooseTargetId(sanitized.phone);
      if (!key || existingKeys.has(key)) continue;
      existingKeys.add(key);
      additions.push(sanitized);
    }

    if (additions.length === 0) {
      return { ok: true, addedCount: 0, draft: this.getDraft() };
    }

    this.draft = {
      ...this.draft,
      contacts: [...this.draft.contacts, ...additions],
      rev: this.draft.rev + 1,
      updatedBy: source
    };

    await this.enqueuePersist();
    this.emitChange();
    return { ok: true, addedCount: additions.length, draft: this.getDraft() };
  }

  public async clearContacts(source: 'desktop' | 'mobile'): Promise<CampaignDraftMutationResult> {
    return this.patchDraft({ contacts: [] }, source);
  }

  public async setMedia(
    media: CampaignMediaMeta,
    source: 'desktop' | 'mobile'
  ): Promise<CampaignDraftMutationResult> {
    return this.patchDraft({ media }, source);
  }

  public async clearMedia(source: 'desktop' | 'mobile'): Promise<CampaignDraftMutationResult> {
    return this.patchDraft({ media: { ...EMPTY_MEDIA } }, source);
  }
}

import * as XLSX from 'xlsx';
import type { ExtractedLead, LeadExtractionFilter, LeadExtractionResult } from '../../shared/leadTypes';
import { isLidRecipient, normalizeJidPhoneDigits, stripJidDevice } from '../../shared/phoneUtils';
import type { IndexedContact, IndexedMessage } from './leadIndexStore';

const MAX_REQUIREMENT_MESSAGES = 5;
const MAX_REQUIREMENT_CHARS = 240;

export interface LeadExtractionSource {
  readAllMessages(): Promise<IndexedMessage[]>;
  getSnapshot(): {
    contacts: Record<string, IndexedContact>;
    lidToPhone: Record<string, string>;
    phoneToLid: Record<string, string>;
  };
  cacheResolvedLidMapping?: (lidJid: string, phoneDigits: string) => void;
}

export interface LeadBlacklistChecker {
  isBlacklisted(target: string): boolean;
}

export type LidFallbackResolver = (lidJid: string) => Promise<string | null>;

export function stripDiacritics(input: string): string {
  return (input || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export function buildWholeWordRegex(rawKeyword: string): RegExp | null {
  const cleaned = stripDiacritics(rawKeyword).trim().replace(/\s+/g, ' ');
  if (!cleaned) return null;
  const escaped = cleaned
    .split(' ')
    .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu');
}

export function parseLocalDateBounds(startDate?: string, endDate?: string): { startMs: number; endMs: number } | { error: string } {
  const parsePart = (raw?: string, isEnd = false): number | null => {
    if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
    const [y, m, d] = raw.trim().split('-').map(Number);
    const dt = isEnd
      ? new Date(y, m - 1, d, 23, 59, 59, 999)
      : new Date(y, m - 1, d, 0, 0, 0, 0);
    if (Number.isNaN(dt.getTime())) return null;
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return null;
    return dt.getTime();
  };

  const startMs = parsePart(startDate, false);
  const endMs = parsePart(endDate, true);
  if (startMs === null || endMs === null) {
    return { error: 'Selecciona una fecha de inicio y una fecha de fin válidas.' };
  }
  if (startMs > endMs) {
    return { error: 'La fecha inicial no puede ser posterior a la fecha final.' };
  }
  return { startMs, endMs };
}

function formatLocalDateDDMMYYYY(tsMs: number): string {
  const d = new Date(tsMs);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`;
}

export function sanitizeExcelFreeText(raw: string): string {
  const text = (raw || '').replace(/\r\n/g, '\n');
  if (!text) return '';
  if (/^[\s\t\r\n]*[=+\-@]/.test(text)) {
    return `'${text}`;
  }
  return text;
}

function cleanRequirementSnippet(text: string): string {
  const compact = text.replace(/\s+/g, ' ').trim();
  if (compact.length <= MAX_REQUIREMENT_CHARS) return compact;
  return `${compact.slice(0, MAX_REQUIREMENT_CHARS - 1)}…`;
}

export class LeadExtractorService {
  private source: LeadExtractionSource;
  private blacklist: LeadBlacklistChecker;
  private lidResolver?: LidFallbackResolver;

  constructor(
    source: LeadExtractionSource,
    blacklist: LeadBlacklistChecker,
    lidResolver?: LidFallbackResolver
  ) {
    this.source = source;
    this.blacklist = blacklist;
    this.lidResolver = lidResolver;
  }

  public async extractLeads(filter: LeadExtractionFilter): Promise<LeadExtractionResult> {
    let startMs = 0;
    let endMs = Number.MAX_SAFE_INTEGER;

    if (filter.dateMode === 'range') {
      const bounds = parseLocalDateBounds(filter.startDate, filter.endDate);
      if ('error' in bounds) {
        return {
          ok: false,
          error: bounds.error,
          leads: [],
          totalFound: 0,
          phoneCount: 0,
          lidOnlyCount: 0,
          excludedSavedCount: 0,
          excludedBlacklistedCount: 0
        };
      }
      startMs = bounds.startMs;
      endMs = bounds.endMs;
    }

    const keywordRegex = buildWholeWordRegex(filter.keyword || '');
    const messages = await this.source.readAllMessages();
    const snapshot = this.source.getSnapshot();
    const lidToPhone = { ...snapshot.lidToPhone };
    const phoneToLid = { ...snapshot.phoneToLid };

    // 1. Filtrar mensajes por rango de fechas
    const inRangeMessages = messages.filter((m) => m.tsMs >= startMs && m.tsMs <= endMs);

    // 2. Resolver mapeos LID faltantes (con cache local)
    const unresolvedLids = new Set<string>();
    for (const m of inRangeMessages) {
      const cleanJid = stripJidDevice(m.jid).toLowerCase();
      const cleanAlt = m.altJid ? stripJidDevice(m.altJid).toLowerCase() : '';
      if (isLidRecipient(cleanJid) && cleanAlt && !isLidRecipient(cleanAlt)) {
        const pn = normalizeJidPhoneDigits(cleanAlt);
        if (pn) {
          lidToPhone[cleanJid] = pn;
          phoneToLid[pn] = cleanJid;
        }
      } else if (!isLidRecipient(cleanJid) && cleanAlt && isLidRecipient(cleanAlt)) {
        const pn = normalizeJidPhoneDigits(cleanJid);
        if (pn) {
          lidToPhone[cleanAlt] = pn;
          phoneToLid[pn] = cleanAlt;
        }
      }
      if (isLidRecipient(cleanJid) && !lidToPhone[cleanJid]) {
        unresolvedLids.add(cleanJid);
      }
    }

    if (this.lidResolver && unresolvedLids.size > 0) {
      const lidList = Array.from(unresolvedLids);
      const batchSize = 5;
      for (let i = 0; i < lidList.length; i += batchSize) {
        const batch = lidList.slice(i, i + batchSize);
        await Promise.all(
          batch.map(async (lid) => {
            try {
              const resolved = await this.lidResolver?.(lid);
              if (resolved) {
                const digits = normalizeJidPhoneDigits(resolved);
                if (digits) {
                  lidToPhone[lid] = digits;
                  phoneToLid[digits] = lid;
                  this.source.cacheResolvedLidMapping?.(lid, digits);
                }
              }
            } catch {
              // Mantener como @lid si no se puede resolver
            }
          })
        );
      }
    }

    // 3. Agrupar mensajes del rango por identidad canónica unificada
    interface LeadBucket {
      targetId: string;
      isLid: boolean;
      phoneDigits?: string;
      lidJid?: string;
      allInRange: IndexedMessage[];
      matched: IndexedMessage[];
    }

    const buckets = new Map<string, LeadBucket>();

    for (const msg of inRangeMessages) {
      const cleanJid = stripJidDevice(msg.jid).toLowerCase();
      let phoneDigits: string | undefined;
      let lidJid: string | undefined;

      if (isLidRecipient(cleanJid)) {
        lidJid = cleanJid;
        phoneDigits = lidToPhone[cleanJid];
      } else {
        phoneDigits = normalizeJidPhoneDigits(cleanJid) || undefined;
        if (!phoneDigits) continue;
        lidJid = phoneToLid[phoneDigits];
      }

      const targetId = phoneDigits || lidJid!;
      const isLid = !phoneDigits;

      let bucket = buckets.get(targetId);
      if (!bucket) {
        bucket = {
          targetId,
          isLid,
          phoneDigits,
          lidJid,
          allInRange: [],
          matched: []
        };
        buckets.set(targetId, bucket);
      } else if (lidJid && !bucket.lidJid) {
        bucket.lidJid = lidJid;
      }

      bucket.allInRange.push(msg);

      const dirOk =
        filter.direction === 'both' ||
        (filter.direction === 'received' && !msg.fromMe) ||
        (filter.direction === 'sent' && msg.fromMe);
      if (dirOk && (!keywordRegex || (msg.text && keywordRegex.test(stripDiacritics(msg.text))))) {
        bucket.matched.push(msg);
      }
    }

    // 4. Evaluar filtros de agendados, blacklist y construir salida
    const leads: ExtractedLead[] = [];
    let excludedSavedCount = 0;
    let excludedBlacklistedCount = 0;

    for (const bucket of buckets.values()) {
      if (bucket.matched.length === 0) continue;

      const phoneContact = bucket.phoneDigits ? snapshot.contacts[bucket.phoneDigits] : undefined;
      const lidContact = bucket.lidJid ? snapshot.contacts[bucket.lidJid] : undefined;

      const savedName = (phoneContact?.savedName || lidContact?.savedName || '').trim();
      const pushName = (phoneContact?.pushName || lidContact?.pushName || '').trim();
      const verifiedName = (phoneContact?.verifiedName || lidContact?.verifiedName || '').trim();
      const isSavedContact = Boolean(savedName);

      if (!filter.includeSavedContacts && isSavedContact) {
        excludedSavedCount++;
        continue;
      }

      const isBlacklisted =
        (bucket.phoneDigits ? this.blacklist.isBlacklisted(bucket.phoneDigits) : false) ||
        (bucket.lidJid ? this.blacklist.isBlacklisted(bucket.lidJid) : false);
      if (isBlacklisted) {
        excludedBlacklistedCount++;
        continue;
      }

      bucket.matched.sort((a, b) => a.tsMs - b.tsMs);
      bucket.allInRange.sort((a, b) => a.tsMs - b.tsMs);

      const dateSet = new Set<string>();
      for (const m of bucket.matched) {
        dateSet.add(formatLocalDateDDMMYYYY(m.tsMs));
      }

      // Hasta los primeros 5 mensajes recibidos con texto en el rango
      const requirements: string[] = [];
      for (const m of bucket.allInRange) {
        if (m.fromMe) continue;
        const snippet = cleanRequirementSnippet(m.text);
        if (!snippet) continue;
        requirements.push(snippet);
        if (requirements.length >= MAX_REQUIREMENT_MESSAGES) break;
      }

      const lastActivityMs = bucket.matched[bucket.matched.length - 1]?.tsMs || 0;

      leads.push({
        targetId: bucket.targetId,
        isLid: bucket.isLid,
        phone: bucket.phoneDigits ? `+${bucket.phoneDigits}` : undefined,
        lidJid: bucket.lidJid,
        name: savedName || pushName || verifiedName || '',
        isSavedContact,
        dates: Array.from(dateSet),
        requirements,
        matchCount: bucket.matched.length,
        lastActivityMs
      });
    }

    leads.sort((a, b) => b.lastActivityMs - a.lastActivityMs);

    const phoneCount = leads.filter((l) => !l.isLid && Boolean(l.phone)).length;
    const lidOnlyCount = leads.length - phoneCount;

    return {
      ok: true,
      leads,
      totalFound: leads.length,
      phoneCount,
      lidOnlyCount,
      excludedSavedCount,
      excludedBlacklistedCount
    };
  }

  public static buildLeadsExcelBuffer(leads: ExtractedLead[]): {
    buffer: Buffer;
    exportedCount: number;
    omittedLidCount: number;
  } {
    const phoneLeads = leads.filter((l) => !l.isLid && Boolean(l.phone));
    const omittedLidCount = leads.length - phoneLeads.length;

    const aoa: string[][] = [
      ['Número', 'Nombre', 'Fecha(s)', 'Requerimiento(s)']
    ];

    for (const lead of phoneLeads) {
      const phoneText = lead.phone || '';
      const nameText = sanitizeExcelFreeText(lead.name || '(Sin nombre)');
      const datesText = lead.dates.join(' | ');
      const reqText = sanitizeExcelFreeText(
        lead.requirements.length > 0 ? lead.requirements.join('\n') : '(Sin texto recibido)'
      );
      aoa.push([phoneText, nameText, datesText, reqText]);
    }

    const wb = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet(aoa);

    // Forzar columna Número como tipo texto ('s') sin apóstrofo literal para evitar notación científica
    for (let r = 1; r < aoa.length; r++) {
      const cellRef = XLSX.utils.encode_cell({ r, c: 0 });
      const cell = sheet[cellRef];
      if (cell) {
        cell.t = 's';
        cell.v = aoa[r][0];
      }
    }

    sheet['!cols'] = [
      { wch: 18 },
      { wch: 24 },
      { wch: 24 },
      { wch: 64 }
    ];
    XLSX.utils.book_append_sheet(wb, sheet, 'Leads');

    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    return {
      buffer,
      exportedCount: phoneLeads.length,
      omittedLidCount
    };
  }
}

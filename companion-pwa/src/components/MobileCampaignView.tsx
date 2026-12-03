import { useEffect, useMemo, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Film,
  Image as ImageIcon,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Send,
  Square,
  Trash2,
  Upload,
  Users,
  X
} from 'lucide-react';
import type { ContactItem } from '../../../src/shared/campaignTypes';
import type {
  CompanionDraftMeta,
  CompanionLiveState,
  SelfMediaCandidate
} from '../../../src/shared/companionProtocol';
import { detectAndFormatPhone } from '../../../src/shared/phoneUtils';
import { companionFirebase } from '../services/firebaseClient';
import { prepareDirectImageUpload } from '../services/imageCompressor';

interface MobileCampaignViewProps {
  pcUid: string;
  pcOnline: boolean;
  live: CompanionLiveState | null;
  draft: CompanionDraftMeta | null;
  contacts: ContactItem[];
  onRefreshDraft: () => Promise<void>;
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

const PENDING_SELF_MEDIA_KEY = 'fcs_pending_self_media_since';

function resolveSpintaxPreview(text: string): string {
  return text.replace(/\{([^{}]+)\}/g, (_match, group: string) => {
    const parts = group.split('|').filter(Boolean);
    if (parts.length === 0) return '';
    return parts[Math.floor(Math.random() * parts.length)];
  });
}

function formatEta(totalSec: number): string {
  if (totalSec <= 0) return '0s';
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s}s`;
  return `${s}s`;
}

function formatBytes(bytes?: number): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MobileCampaignView({
  pcUid,
  pcOnline,
  live,
  draft,
  contacts,
  onRefreshDraft,
  onToast
}: MobileCampaignViewProps) {
  const [messageText, setMessageText] = useState(draft?.messageText || '');
  const [minDelay, setMinDelay] = useState(draft?.minDelay || 30);
  const [maxDelay, setMaxDelay] = useState(draft?.maxDelay || 120);
  const [previewSeed, setPreviewSeed] = useState(0);
  const [savingDraft, setSavingDraft] = useState(false);

  const [manualInput, setManualInput] = useState('');
  const [showContactsModal, setShowContactsModal] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  // Hybrid media states
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const excelInputRef = useRef<HTMLInputElement | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [selfMediaModalOpen, setSelfMediaModalOpen] = useState(false);
  const [selfMediaSinceMs, setSelfMediaSinceMs] = useState<number>(0);
  const [capturingSelfMedia, setCapturingSelfMedia] = useState(false);
  const [selfCandidate, setSelfCandidate] = useState<SelfMediaCandidate | null>(null);

  // Local 1s ETA countdown
  const [liveEtaDisplay, setLiveEtaDisplay] = useState(0);

  const lastSyncedRevRef = useRef<number>(-1);
  useEffect(() => {
    if (draft && draft.rev !== lastSyncedRevRef.current) {
      lastSyncedRevRef.current = draft.rev;
      setMessageText(draft.messageText || '');
      setMinDelay(draft.minDelay || 30);
      setMaxDelay(draft.maxDelay || 120);
    }
  }, [draft]);

  // Hidratar flujo de chat propio si el SO recargó la PWA al volver de WhatsApp
  useEffect(() => {
    try {
      const saved = localStorage.getItem(PENDING_SELF_MEDIA_KEY);
      if (saved) {
        const ts = Number(saved);
        if (Number.isFinite(ts) && Date.now() - ts < 15 * 60 * 1000) {
          setSelfMediaSinceMs(ts);
          setSelfMediaModalOpen(true);
        } else {
          localStorage.removeItem(PENDING_SELF_MEDIA_KEY);
        }
      }
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const baseEta = live?.progress?.etaSeconds || 0;
    setLiveEtaDisplay(baseEta);
    if (!live?.isSending || live?.isPaused || baseEta <= 0) return;
    const timer = setInterval(() => {
      setLiveEtaDisplay((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => clearInterval(timer);
  }, [live?.progress?.etaSeconds, live?.isSending, live?.isPaused]);

  const isSending = Boolean(live?.isSending);
  const isPaused = Boolean(live?.isPaused);
  const waReady = live?.waStatus === 'READY';
  const contactsCount = draft?.contactsCount ?? contacts.length;

  const renderedPreview = useMemo(() => {
    void previewSeed;
    return resolveSpintaxPreview(messageText);
  }, [messageText, previewSeed]);

  const estimatedDraftEtaSec = useMemo(() => {
    if (contactsCount === 0) return 0;
    const avgDelay = (Math.max(5, minDelay) + Math.max(minDelay, maxDelay)) / 2;
    const perItem = avgDelay + 8 + (draft?.media?.hasMedia ? 5 : 0);
    return Math.round(contactsCount * perItem);
  }, [contactsCount, minDelay, maxDelay, draft?.media?.hasMedia]);

  const dirtyDraft =
    draft !== null &&
    (messageText !== draft.messageText || minDelay !== draft.minDelay || maxDelay !== draft.maxDelay);

  const handleSaveDraft = async () => {
    if (!pcOnline || isSending) return;
    setSavingDraft(true);
    try {
      await companionFirebase.sendCommand(pcUid, 'update-draft', {
        messageText,
        minDelay,
        maxDelay
      });
      await onRefreshDraft();
      onToast('Borrador sincronizado con la PC', 'success');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'No se pudo guardar el borrador.', 'error');
    } finally {
      setSavingDraft(false);
    }
  };

  const handleAddManualContacts = async () => {
    const tokens = manualInput
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    const parsed: ContactItem[] = [];
    for (const token of tokens) {
      const det = detectAndFormatPhone(token);
      if (det) {
        parsed.push({
          phone: det.phone,
          localNumber: det.localNumber,
          countryDial: det.countryDial,
          validation: 'unknown'
        });
      }
    }
    if (parsed.length === 0) {
      onToast('No se detectaron números válidos.', 'error');
      return;
    }
    setBusyAction('add-contacts');
    try {
      const ack = await companionFirebase.sendCommand(pcUid, 'add-contacts', { contacts: parsed });
      const added = (ack.data as { addedCount?: number } | undefined)?.addedCount ?? parsed.length;
      setManualInput('');
      await onRefreshDraft();
      onToast(`Se agregaron ${added} contacto(s).`, 'success');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Error agregando contactos.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleExcelImport = async (file: File) => {
    setBusyAction('excel');
    try {
      const buf = await file.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array' });
      const sheetName = wb.SheetNames[0];
      if (!sheetName) throw new Error('El archivo no contiene hojas.');
      const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sheetName], { header: 1 });
      const found: ContactItem[] = [];
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        for (const cell of row) {
          const str = String(cell ?? '').trim();
          if (str.replace(/\D/g, '').length >= 7) {
            const det = detectAndFormatPhone(str);
            if (det) {
              found.push({
                phone: det.phone,
                localNumber: det.localNumber,
                countryDial: det.countryDial,
                validation: 'unknown'
              });
              break;
            }
          }
        }
      }
      if (found.length === 0) {
        throw new Error('No se encontraron números telefónicos válidos en el archivo.');
      }
      const ack = await companionFirebase.sendCommand(pcUid, 'add-contacts', {
        contacts: found.slice(0, 1500)
      });
      const added = (ack.data as { addedCount?: number } | undefined)?.addedCount ?? found.length;
      await onRefreshDraft();
      onToast(`Importados ${added} contacto(s) desde ${file.name}.`, 'success');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'No se pudo leer el Excel.', 'error');
    } finally {
      setBusyAction(null);
      if (excelInputRef.current) excelInputRef.current.value = '';
    }
  };

  const handleClearContacts = async () => {
    setBusyAction('clear-contacts');
    try {
      await companionFirebase.sendCommand(pcUid, 'clear-contacts');
      await onRefreshDraft();
      setShowContactsModal(false);
      onToast('Audiencia limpiada.', 'info');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Error limpiando contactos.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDirectImageFile = async (file: File) => {
    setUploadingImage(true);
    try {
      const prepared = await prepareDirectImageUpload(file);
      await companionFirebase.uploadDirectImage(pcUid, {
        base64: prepared.base64,
        mimeType: prepared.mimeType,
        fileName: prepared.fileName
      });
      await onRefreshDraft();
      onToast(`Imagen adjuntada (${formatBytes(prepared.sizeBytes)}).`, 'success');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Error subiendo imagen.', 'error');
    } finally {
      setUploadingImage(false);
      if (imageInputRef.current) imageInputRef.current.value = '';
    }
  };

  const openSelfMediaGuide = () => {
    const now = Date.now();
    setSelfMediaSinceMs(now);
    setSelfCandidate(null);
    setSelfMediaModalOpen(true);
    try {
      localStorage.setItem(PENDING_SELF_MEDIA_KEY, String(now));
    } catch {
      // ignore
    }
  };

  const closeSelfMediaGuide = () => {
    setSelfMediaModalOpen(false);
    setSelfCandidate(null);
    try {
      localStorage.removeItem(PENDING_SELF_MEDIA_KEY);
    } catch {
      // ignore
    }
  };

  const handleCaptureSelfMedia = async () => {
    setCapturingSelfMedia(true);
    try {
      const ack = await companionFirebase.sendCommand(
        pcUid,
        'capture-self-media',
        { sinceMs: selfMediaSinceMs || Date.now() - 120_000 },
        25_000
      );
      const candidate = ack.data as SelfMediaCandidate | undefined;
      if (!candidate?.candidateId) {
        throw new Error('No se recibió vista previa del archivo capturado.');
      }
      setSelfCandidate(candidate);
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'No se encontró archivo reciente en tu chat.', 'error');
    } finally {
      setCapturingSelfMedia(false);
    }
  };

  const handleConfirmSelfMedia = async () => {
    if (!selfCandidate) return;
    setCapturingSelfMedia(true);
    try {
      await companionFirebase.sendCommand(pcUid, 'confirm-self-media', {
        candidateId: selfCandidate.candidateId
      });
      closeSelfMediaGuide();
      await onRefreshDraft();
      onToast('Archivo adjuntado a la campaña.', 'success');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'No se pudo confirmar el archivo.', 'error');
    } finally {
      setCapturingSelfMedia(false);
    }
  };

  const handleClearMedia = async () => {
    setBusyAction('clear-media');
    try {
      await companionFirebase.sendCommand(pcUid, 'clear-media');
      await onRefreshDraft();
      onToast('Adjunto eliminado.', 'info');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'No se pudo quitar el adjunto.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleCampaignControl = async (cmd: 'start-campaign' | 'pause-campaign' | 'resume-campaign' | 'stop-campaign') => {
    if (cmd === 'start-campaign' && dirtyDraft) {
      await handleSaveDraft();
    }
    setBusyAction(cmd);
    try {
      await companionFirebase.sendCommand(pcUid, cmd);
      if (cmd === 'start-campaign') onToast('Campaña iniciada en la PC.', 'success');
      if (cmd === 'pause-campaign') onToast('Campaña pausada.', 'info');
      if (cmd === 'resume-campaign') onToast('Campaña reanudada.', 'success');
      if (cmd === 'stop-campaign') onToast('Deteniendo campaña...', 'info');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'No se pudo ejecutar la acción.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const progressPct =
    live?.progress && live.progress.total > 0
      ? Math.min(100, Math.round((live.progress.processed / live.progress.total) * 100))
      : 0;

  return (
    <div className="space-y-4 pb-6 w-full min-w-0">
      {/* Tarjeta de estado / progreso en vivo */}
      {isSending ? (
        <section className="rounded-2xl bg-white dark:bg-[#12161C] border border-fc-500/40 p-4 space-y-3 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span
                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                  isPaused ? 'bg-amber-500' : 'bg-fc-500 animate-pulse'
                }`}
              />
              <span className="text-sm font-bold truncate">
                {isPaused ? 'Campaña en pausa' : 'Enviando campaña...'}
              </span>
            </div>
            <span className="text-xs font-mono font-bold text-fc-600 dark:text-fc-400 tabular-nums shrink-0">
              {live?.progress?.processed || 0}/{live?.progress?.total || 0} ({progressPct}%)
            </span>
          </div>

          <div className="w-full h-2.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full transition-all duration-500 ${isPaused ? 'bg-amber-500' : 'bg-fc-500'}`}
              style={{ width: `${progressPct}%` }}
            />
          </div>

          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-xl bg-fc-50 dark:bg-fc-500/10 py-2">
              <div className="text-sm font-extrabold text-fc-700 dark:text-fc-400 tabular-nums">
                {live?.progress?.successCount || 0}
              </div>
              <div className="text-[10px] font-semibold text-slate-500">Enviados</div>
            </div>
            <div className="rounded-xl bg-rose-50 dark:bg-rose-500/10 py-2">
              <div className="text-sm font-extrabold text-rose-600 dark:text-rose-400 tabular-nums">
                {live?.progress?.errorCount || 0}
              </div>
              <div className="text-[10px] font-semibold text-slate-500">Fallidos</div>
            </div>
            <div className="rounded-xl bg-slate-100 dark:bg-slate-800 py-2">
              <div className="text-sm font-extrabold text-slate-700 dark:text-slate-200 tabular-nums">
                {live?.progress?.skippedCount || 0}
              </div>
              <div className="text-[10px] font-semibold text-slate-500">Omitidos</div>
            </div>
          </div>

          <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
            <span className="truncate">{live?.activeDelay?.reason || (isPaused ? 'Pausado por usuario' : 'Procesando...')}</span>
            <span className="inline-flex items-center gap-1 font-mono font-semibold shrink-0 ml-2">
              <Clock className="w-3.5 h-3.5" />
              ETA {formatEta(liveEtaDisplay)}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2.5 pt-1">
            {isPaused ? (
              <button
                type="button"
                disabled={!pcOnline || busyAction !== null}
                onClick={() => void handleCampaignControl('resume-campaign')}
                className="py-3 rounded-xl bg-fc-600 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-40"
              >
                <Play className="w-4 h-4 fill-white" />
                <span>Reanudar</span>
              </button>
            ) : (
              <button
                type="button"
                disabled={!pcOnline || busyAction !== null}
                onClick={() => void handleCampaignControl('pause-campaign')}
                className="py-3 rounded-xl bg-amber-500 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-40"
              >
                <Pause className="w-4 h-4 fill-white" />
                <span>Pausar</span>
              </button>
            )}
            <button
              type="button"
              disabled={!pcOnline || busyAction !== null}
              onClick={() => void handleCampaignControl('stop-campaign')}
              className="py-3 rounded-xl bg-rose-600 text-white font-bold text-xs flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              <Square className="w-4 h-4 fill-white" />
              <span>Detener</span>
            </button>
          </div>
        </section>
      ) : (
        <section className="rounded-2xl bg-white dark:bg-[#12161C] border border-slate-200/90 dark:border-[#252B33] p-4 space-y-3 shadow-xs">
          <div className="flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-slate-900 dark:text-white">Lista para enviar</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {contactsCount} contacto(s) · ETA aprox. {formatEta(estimatedDraftEtaSec)}
              </p>
            </div>
            {dirtyDraft && (
              <button
                type="button"
                disabled={!pcOnline || savingDraft}
                onClick={() => void handleSaveDraft()}
                className="px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-700 text-white text-[11px] font-bold"
              >
                {savingDraft ? 'Guardando...' : 'Guardar'}
              </button>
            )}
          </div>

          <button
            type="button"
            disabled={
              !pcOnline ||
              !waReady ||
              contactsCount === 0 ||
              (!messageText.trim() && !draft?.media?.hasMedia) ||
              busyAction !== null
            }
            onClick={() => void handleCampaignControl('start-campaign')}
            className="w-full py-3.5 rounded-2xl bg-fc-600 hover:bg-fc-700 active:scale-[0.99] disabled:opacity-40 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-xs"
          >
            {busyAction === 'start-campaign' ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Send className="w-4 h-4" />
            )}
            <span>Iniciar Campaña ({contactsCount})</span>
          </button>
        </section>
      )}

      {/* 1. Audiencia */}
      <section className="rounded-2xl bg-white dark:bg-[#12161C] border border-slate-200/90 dark:border-[#252B33] p-4 space-y-3 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Users className="w-4 h-4 text-fc-600 dark:text-fc-400 shrink-0" />
            <h2 className="text-sm font-bold truncate">1. Audiencia ({contactsCount})</h2>
          </div>
          {contactsCount > 0 && (
            <button
              type="button"
              onClick={() => setShowContactsModal(true)}
              className="text-xs font-semibold text-fc-600 dark:text-fc-400 shrink-0"
            >
              Ver lista
            </button>
          )}
        </div>

        <div className="flex gap-2">
          <input
            type="text"
            disabled={!pcOnline || isSending}
            value={manualInput}
            onChange={(e) => setManualInput(e.target.value)}
            placeholder="Ej: +593991234567, +593..."
            className="flex-1 min-w-0 px-3 py-2.5 rounded-xl border border-slate-300 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-xs focus:outline-none focus:ring-2 focus:ring-fc-500"
          />
          <button
            type="button"
            disabled={!pcOnline || isSending || !manualInput.trim() || busyAction !== null}
            onClick={() => void handleAddManualContacts()}
            className="px-3.5 py-2.5 rounded-xl bg-fc-600 text-white text-xs font-bold flex items-center gap-1 disabled:opacity-40 shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Agregar</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={excelInputRef}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleExcelImport(f);
            }}
          />
          <button
            type="button"
            disabled={!pcOnline || isSending || busyAction !== null}
            onClick={() => excelInputRef.current?.click()}
            className="flex-1 py-2.5 px-3 rounded-xl border border-slate-200 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40"
          >
            <FileSpreadsheet className="w-4 h-4 text-fc-600 dark:text-fc-400" />
            <span>{busyAction === 'excel' ? 'Importando...' : 'Importar Excel / CSV'}</span>
          </button>

          {contactsCount > 0 && !isSending && (
            <button
              type="button"
              disabled={!pcOnline || busyAction !== null}
              onClick={() => void handleClearContacts()}
              className="p-2.5 rounded-xl border border-rose-200 dark:border-rose-500/30 text-rose-600 dark:text-rose-400 disabled:opacity-40"
              title="Vaciar audiencia"
            >
              <Trash2 className="w-4 h-4" />
            </button>
          )}
        </div>
      </section>

      {/* 2. Mensaje y Vista Previa */}
      <section className="rounded-2xl bg-white dark:bg-[#12161C] border border-slate-200/90 dark:border-[#252B33] p-4 space-y-3 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold">2. Mensaje</h2>
          <button
            type="button"
            onClick={() => setPreviewSeed((s) => s + 1)}
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-fc-600 dark:text-fc-400"
          >
            <RefreshCw className="w-3 h-3" /> Variar Spintax
          </button>
        </div>

        <textarea
          rows={4}
          disabled={!pcOnline || isSending}
          value={messageText}
          onChange={(e) => setMessageText(e.target.value)}
          onBlur={() => {
            if (dirtyDraft && pcOnline && !isSending) void handleSaveDraft();
          }}
          placeholder="Escribe tu mensaje aquí. Puedes usar {Hola|Buen día} para variar el texto..."
          className="w-full p-3 rounded-xl border border-slate-300 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-sm leading-relaxed focus:outline-none focus:ring-2 focus:ring-fc-500 resize-none"
        />

        {(draft?.spintaxTags || []).length > 0 && !isSending && (
          <div className="flex flex-wrap gap-1.5">
            {(draft?.spintaxTags || []).map((tag) => (
              <button
                key={tag.label}
                type="button"
                onClick={() => setMessageText((prev) => (prev ? `${prev} ${tag.value}` : tag.value))}
                className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-[#1B212A] text-[11px] font-semibold text-slate-700 dark:text-slate-300"
              >
                + {tag.label}
              </button>
            ))}
          </div>
        )}

        {/* Burbuja vista previa WhatsApp */}
        <div className="rounded-xl p-3 bg-[#EFEAE2] dark:bg-[#0B141A] border border-slate-200/80 dark:border-[#252B33]">
          <div className="rounded-xl rounded-tr-xs p-2.5 bg-[#D9FDD3] dark:bg-[#005C4B] text-slate-900 dark:text-slate-100 text-xs space-y-2 shadow-xs">
            {draft?.media?.hasMedia && draft.media.thumbnailDataUrl && (
              <div className="relative">
                <img
                  src={draft.media.thumbnailDataUrl}
                  alt="Vista previa"
                  className="w-full max-h-36 object-cover rounded-lg"
                />
                {draft.media.mediaType === 'video' && (
                  <span className="absolute bottom-1.5 right-1.5 px-1.5 py-0.5 rounded bg-black/75 text-white text-[10px] font-bold">
                    VIDEO
                  </span>
                )}
              </div>
            )}
            <p className="whitespace-pre-wrap break-words leading-relaxed">
              {renderedPreview || <span className="opacity-60 italic">Vista previa del mensaje...</span>}
            </p>
            <div className="text-[10px] opacity-70 text-right">09:45 ✓✓</div>
          </div>
        </div>
      </section>

      {/* 3. Adjunto Multimedia (Híbrido) */}
      <section className="rounded-2xl bg-white dark:bg-[#12161C] border border-slate-200/90 dark:border-[#252B33] p-4 space-y-3 shadow-xs">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ImageIcon className="w-4 h-4 text-fc-600 dark:text-fc-400" />
            <h2 className="text-sm font-bold">3. Adjunto Multimedia</h2>
          </div>
          {draft?.media?.hasMedia && !isSending && (
            <button
              type="button"
              disabled={!pcOnline || busyAction !== null}
              onClick={() => void handleClearMedia()}
              className="text-xs font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1"
            >
              <X className="w-3.5 h-3.5" /> Quitar
            </button>
          )}
        </div>

        {draft?.media?.hasMedia ? (
          <div className="rounded-xl border border-slate-200 dark:border-[#252B33] bg-slate-50 dark:bg-[#171C23] p-3 flex items-center gap-3">
            {draft.media.thumbnailDataUrl ? (
              <div className="relative shrink-0">
                <img
                  src={draft.media.thumbnailDataUrl}
                  alt="Adjunto"
                  className="w-16 h-16 rounded-lg object-cover border border-black/10"
                />
                {draft.media.mediaType === 'video' && (
                  <span className="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/75 text-white text-[9px] font-bold">
                    VID
                  </span>
                )}
              </div>
            ) : (
              <div className="w-16 h-16 rounded-lg bg-slate-200 dark:bg-slate-800 flex items-center justify-center shrink-0">
                <Film className="w-6 h-6 text-slate-500" />
              </div>
            )}
            <div className="min-w-0 flex-1">
              <p className="text-xs font-bold truncate">{draft.media.filename || 'Archivo adjunto'}</p>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {draft.media.mediaType === 'video' ? 'Video' : 'Imagen'}
                {draft.media.sizeBytes ? ` · ${formatBytes(draft.media.sizeBytes)}` : ''}
              </p>
            </div>
          </div>
        ) : (
          <div className="space-y-2.5">
            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleDirectImageFile(f);
              }}
            />
            <button
              type="button"
              disabled={!pcOnline || isSending || uploadingImage}
              onClick={() => imageInputRef.current?.click()}
              className="w-full py-3 rounded-xl bg-fc-600/10 hover:bg-fc-600/15 border border-fc-500/30 text-fc-700 dark:text-fc-400 text-xs font-bold flex items-center justify-center gap-2 disabled:opacity-40"
            >
              {uploadingImage ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Upload className="w-4 h-4" />
              )}
              <span>{uploadingImage ? 'Subiendo imagen...' : 'Elegir imagen de galería'}</span>
            </button>

            <button
              type="button"
              disabled={!pcOnline || !waReady || isSending}
              onClick={openSelfMediaGuide}
              className="w-full py-2.5 px-3 rounded-xl border border-slate-200 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-slate-700 dark:text-slate-300 text-xs font-semibold flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              <Film className="w-4 h-4 text-slate-500" />
              <span>¿Video o archivo pesado? Enviar vía WhatsApp</span>
            </button>
          </div>
        )}
      </section>

      {/* 4. Cadencia (Retardos) */}
      <section className="rounded-2xl bg-white dark:bg-[#12161C] border border-slate-200/90 dark:border-[#252B33] p-4 space-y-2.5 shadow-xs">
        <h2 className="text-sm font-bold">4. Pausa entre mensajes (segundos)</h2>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">Mínimo (seg)</label>
            <input
              type="number"
              min={5}
              max={600}
              disabled={!pcOnline || isSending}
              value={minDelay}
              onChange={(e) => setMinDelay(Math.max(5, Number(e.target.value) || 5))}
              onBlur={() => {
                if (dirtyDraft && pcOnline && !isSending) void handleSaveDraft();
              }}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-sm font-mono font-bold"
            />
          </div>
          <div>
            <label className="block text-[11px] text-slate-500 mb-1">Máximo (seg)</label>
            <input
              type="number"
              min={minDelay}
              max={1200}
              disabled={!pcOnline || isSending}
              value={maxDelay}
              onChange={(e) => setMaxDelay(Math.max(minDelay, Number(e.target.value) || minDelay))}
              onBlur={() => {
                if (dirtyDraft && pcOnline && !isSending) void handleSaveDraft();
              }}
              className="w-full px-3 py-2 rounded-xl border border-slate-300 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-sm font-mono font-bold"
            />
          </div>
        </div>
      </section>

      {/* Modal: Lista de contactos */}
      {showContactsModal && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-end sm:items-center justify-center p-3">
          <div className="w-full max-w-md max-h-[75dvh] rounded-3xl bg-white dark:bg-[#12161C] border border-slate-200 dark:border-[#252B33] flex flex-col overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-200 dark:border-[#252B33] flex items-center justify-between">
              <span className="text-sm font-bold">Contactos ({contacts.length})</span>
              <button type="button" onClick={() => setShowContactsModal(false)} className="p-1.5">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1F252E] px-4">
              {contacts.map((c, idx) => (
                <div key={`${c.phone}_${idx}`} className="py-2.5 flex items-center justify-between text-xs">
                  <span className="font-mono font-semibold truncate">{c.phone}</span>
                  {c.name && <span className="text-slate-500 truncate ml-2">{c.name}</span>}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Modal alternativo: Video / archivo pesado vía chat propio de WhatsApp */}
      {selfMediaModalOpen && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-4">
          <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#12161C] border border-slate-200 dark:border-[#252B33] p-5 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">
                {selfCandidate ? 'Confirmar archivo detectado' : 'Adjuntar vía tu chat de WhatsApp'}
              </h3>
              <button type="button" onClick={closeSelfMediaGuide} className="p-1">
                <X className="w-4 h-4" />
              </button>
            </div>

            {!selfCandidate ? (
              <>
                <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                  Los videos o archivos pesados no se suben directamente desde el navegador móvil. Usa tu propio chat de WhatsApp para transferirlo al instante a tu PC:
                </p>
                <ol className="text-xs space-y-2 text-slate-700 dark:text-slate-200 list-decimal pl-4">
                  <li>Abre WhatsApp en este teléfono y entra a tu chat propio (<strong>Tú / Mensajes conmigo mismo</strong>).</li>
                  <li>Envíate el video o imagen que deseas usar en la campaña.</li>
                  <li>Vuelve aquí y toca el botón <strong>Enviado</strong>.</li>
                </ol>
                <div className="flex gap-2 pt-1">
                  <button
                    type="button"
                    onClick={closeSelfMediaGuide}
                    className="flex-1 py-3 rounded-xl border border-slate-300 dark:border-[#2C333D] text-xs font-bold"
                  >
                    Cancelar
                  </button>
                  <button
                    type="button"
                    disabled={capturingSelfMedia}
                    onClick={() => void handleCaptureSelfMedia()}
                    className="flex-1 py-3 rounded-xl bg-fc-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-50"
                  >
                    {capturingSelfMedia ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    <span>{capturingSelfMedia ? 'Buscando...' : 'Enviado'}</span>
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="rounded-2xl border border-slate-200 dark:border-[#252B33] bg-slate-50 dark:bg-[#171C23] p-3 flex items-center gap-3">
                  {selfCandidate.thumbnailDataUrl ? (
                    <img
                      src={selfCandidate.thumbnailDataUrl}
                      alt="Miniatura"
                      className="w-16 h-16 rounded-xl object-cover shrink-0"
                    />
                  ) : (
                    <div className="w-16 h-16 rounded-xl bg-slate-200 dark:bg-slate-800 flex items-center justify-center shrink-0">
                      <Film className="w-6 h-6 text-slate-500" />
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-bold truncate">{selfCandidate.filename}</p>
                    <p className="text-[11px] text-slate-500">
                      {selfCandidate.mediaType === 'video' ? 'Video' : 'Imagen'} · {formatBytes(selfCandidate.sizeBytes)}
                    </p>
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    type="button"
                    disabled={capturingSelfMedia}
                    onClick={() => setSelfCandidate(null)}
                    className="flex-1 py-3 rounded-xl border border-slate-300 dark:border-[#2C333D] text-xs font-bold"
                  >
                    No es este
                  </button>
                  <button
                    type="button"
                    disabled={capturingSelfMedia}
                    onClick={() => void handleConfirmSelfMedia()}
                    className="flex-1 py-3 rounded-xl bg-fc-600 text-white text-xs font-bold flex items-center justify-center gap-1.5"
                  >
                    {capturingSelfMedia ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    <span>Confirmar</span>
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

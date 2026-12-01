import React, { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Download,
  Filter,
  Loader2,
  RefreshCw,
  RotateCcw,
  Search,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import type {
  ExtractedLead,
  LeadExtractionResult,
  LeadMessageDirection,
  LeadSyncStatus
} from '../types';

interface LeadExtractorModalProps {
  open: boolean;
  onClose: () => void;
  syncStatus: LeadSyncStatus;
  isSending: boolean;
  isDark: boolean;
  onRelinkForHistory: () => Promise<void>;
  onAddLeadsToSender: (leads: ExtractedLead[]) => { addedCount: number; duplicateCount: number };
  onNotify: (title: string, message?: string, type?: 'success' | 'error' | 'info' | 'warn') => void;
}

function getLocalDateInputValue(offsetDays = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export const LeadExtractorModal: React.FC<LeadExtractorModalProps> = ({
  open,
  onClose,
  syncStatus,
  isSending,
  isDark,
  onRelinkForHistory,
  onAddLeadsToSender,
  onNotify
}) => {
  const [dateMode, setDateMode] = useState<'range' | 'all'>('range');
  const [startDate, setStartDate] = useState<string>(() => getLocalDateInputValue(-7));
  const [endDate, setEndDate] = useState<string>(() => getLocalDateInputValue(0));
  const [keyword, setKeyword] = useState<string>('');
  const [direction, setDirection] = useState<LeadMessageDirection>('received');
  const [includeSavedContacts, setIncludeSavedContacts] = useState<boolean>(false);

  const [viewState, setViewState] = useState<'filters' | 'extracting' | 'results'>('filters');
  const [extractPct, setExtractPct] = useState<number>(0);
  const [extractStageText, setExtractStageText] = useState<string>('Preparando búsqueda...');
  const [extractError, setExtractError] = useState<string>('');
  const [result, setResult] = useState<LeadExtractionResult | null>(null);
  const [addedToSenderInfo, setAddedToSenderInfo] = useState<{ addedCount: number; duplicateCount: number } | null>(null);
  const [isExportingExcel, setIsExportingExcel] = useState<boolean>(false);
  const [isRelinking, setIsRelinking] = useState<boolean>(false);
  const progressTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const runIdRef = useRef<number>(0);

  const clearProgressTimer = () => {
    if (progressTimerRef.current) {
      clearInterval(progressTimerRef.current);
      progressTimerRef.current = null;
    }
  };

  const isDisconnected = syncStatus.phase === 'disconnected';

  useEffect(() => {
    const ref = runIdRef;
    return () => {
      ref.current++;
      clearProgressTimer();
    };
  }, []);

  useEffect(() => {
    if (!open) return;
    setExtractError('');
    setAddedToSenderInfo(null);
  }, [open]);

  useEffect(() => {
    runIdRef.current++;
    clearProgressTimer();
    setViewState('filters');
    setResult(null);
    setAddedToSenderInfo(null);
    setExtractError('');
    setExtractPct(0);
  }, [syncStatus.accountPhone, isDisconnected]);

  if (!open) return null;

  const hasKeyword = keyword.trim().length > 0;

  const handleRunExtraction = async () => {
    if (!window.electronAPI || viewState === 'extracting' || isDisconnected) return;
    if (dateMode === 'range' && (!startDate || !endDate)) {
      setExtractError('Selecciona una fecha inicial y una fecha final.');
      return;
    }
    if (dateMode === 'range' && startDate > endDate) {
      setExtractError('La fecha inicial no puede ser posterior a la fecha final.');
      return;
    }

    const currentRunId = ++runIdRef.current;
    clearProgressTimer();
    setExtractError('');
    setAddedToSenderInfo(null);
    setViewState('extracting');
    setExtractPct(12);
    setExtractStageText('Leyendo historial indexado de WhatsApp...');

    const stages: Array<{ pct: number; text: string }> = [
      { pct: 34, text: 'Filtrando conversaciones en el rango seleccionado...' },
      { pct: 62, text: 'Evaluando coincidencias y unificando identidades...' },
      { pct: 86, text: 'Descartando lista de exclusión y preparando resumen...' }
    ];

    let stepIdx = 0;
    progressTimerRef.current = setInterval(() => {
      if (runIdRef.current !== currentRunId) {
        clearProgressTimer();
        return;
      }
      if (stepIdx < stages.length) {
        setExtractPct(stages[stepIdx].pct);
        setExtractStageText(stages[stepIdx].text);
        stepIdx++;
      } else {
        setExtractPct((prev) => (prev < 94 ? prev + 2 : prev));
      }
    }, 140);

    try {
      const [res] = await Promise.all([
        window.electronAPI.extractLeads({
          dateMode,
          startDate: dateMode === 'range' ? startDate : undefined,
          endDate: dateMode === 'range' ? endDate : undefined,
          keyword: hasKeyword ? keyword.trim() : undefined,
          direction: hasKeyword ? direction : 'both',
          includeSavedContacts
        }),
        new Promise((resolve) => setTimeout(resolve, 420))
      ]);

      clearProgressTimer();
      if (runIdRef.current !== currentRunId) return;

      if (!res.ok) {
        setViewState('filters');
        setExtractError(res.error || 'No se pudo completar la extracción de leads.');
        return;
      }

      setExtractPct(100);
      setExtractStageText('Búsqueda completada');
      setResult(res);
      setViewState('results');
    } catch (err: unknown) {
      clearProgressTimer();
      if (runIdRef.current !== currentRunId) return;
      setViewState('filters');
      setExtractError(err instanceof Error ? err.message : 'Error inesperado al extraer leads.');
    }
  };

  const handleAddToSender = () => {
    if (!result || result.leads.length === 0 || isSending) return;
    const stats = onAddLeadsToSender(result.leads);
    setAddedToSenderInfo(stats);
  };

  const handleExportExcel = async () => {
    if (!window.electronAPI || !result || result.phoneCount === 0) return;
    setIsExportingExcel(true);
    try {
      const res = await window.electronAPI.exportLeadsExcel(result.leads);
      if (res.canceled) return;
      if (res.ok) {
        const omitMsg = res.omittedLidCount > 0
          ? ` (${res.omittedLidCount} ID privado de WhatsApp omitido sin teléfono)`
          : '';
        onNotify(
          'Base Excel generada',
          `${res.exportedCount} lead(s) exportados en .xlsx.${omitMsg}`,
          'success'
        );
      } else {
        onNotify('No se pudo exportar', res.error || 'Error al generar el archivo Excel.', 'error');
      }
    } catch (err: unknown) {
      onNotify(
        'Error al exportar',
        err instanceof Error ? err.message : 'No se pudo generar el archivo Excel.',
        'error'
      );
    } finally {
      setIsExportingExcel(false);
    }
  };

  const handleNewSearch = () => {
    runIdRef.current++;
    clearProgressTimer();
    setResult(null);
    setAddedToSenderInfo(null);
    setExtractError('');
    setExtractPct(0);
    setViewState('filters');
  };

  const handleRelinkClick = async () => {
    if (isSending || isRelinking || viewState === 'extracting') return;
    setIsRelinking(true);
    try {
      await onRelinkForHistory();
    } catch (err: unknown) {
      onNotify(
        'Error al revincular',
        err instanceof Error ? err.message : 'No se pudo iniciar la revinculación.',
        'error'
      );
    } finally {
      setIsRelinking(false);
    }
  };

  const panelClass = isDark
    ? 'bg-[#161B22] border-[#30363D] text-slate-100'
    : 'bg-white border-slate-200 text-slate-900';

  const inputClass = isDark
    ? 'bg-[#0F1318] border-[#30363D] text-slate-100 placeholder:text-slate-500'
    : 'bg-slate-50 border-slate-200 text-slate-900 placeholder:text-slate-400';

  const circleRadius = 42;
  const circleCircumference = 2 * Math.PI * circleRadius;
  const strokeDashoffset = circleCircumference - (extractPct / 100) * circleCircumference;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={() => {
        if (viewState !== 'extracting') onClose();
      }}
    >
      <div
        className={`w-full max-w-xl rounded-2xl border shadow-2xl overflow-hidden ${panelClass}`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div
          className={`flex items-center justify-between px-5 py-4 border-b ${
            isDark ? 'border-[#252B33]' : 'border-slate-200'
          }`}
        >
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-fc-500/15 text-fc-500 flex items-center justify-center">
              <Users className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold">Extraer Leads desde WhatsApp</h2>
              <p className={`text-[11px] ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                {syncStatus.chatsIndexed} chats · {syncStatus.messagesIndexed} mensajes indexados en esta cuenta
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={viewState === 'extracting'}
            onClick={onClose}
            aria-label="Cerrar extractor de leads"
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 disabled:opacity-40 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
          {/* Banner de estado de sincronización */}
          {syncStatus.phase === 'legacy_needs_rescan' && (
            <div
              className={`rounded-xl border p-3.5 text-xs space-y-2 ${
                isDark
                  ? 'bg-amber-950/35 border-amber-500/40 text-amber-200'
                  : 'bg-amber-50 border-amber-300 text-amber-900'
              }`}
            >
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <p className="font-bold">Historial anterior pendiente de sincronización</p>
                  <p className="opacity-90">
                    Esta sesión se vinculó antes de activar el historial completo. Puedes buscar en los mensajes nuevos ya recibidos, pero para consultar campañas pasadas y agenda completa realiza una revinculación única de QR.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isSending || isRelinking || viewState === 'extracting'}
                onClick={() => void handleRelinkClick()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold disabled:opacity-40 transition-colors"
              >
                {isRelinking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                Revincular WhatsApp para traer historial
              </button>
            </div>
          )}

          {syncStatus.phase === 'syncing' && (
            <div
              className={`rounded-xl border p-3 text-xs space-y-2 ${
                isDark
                  ? 'bg-sky-950/35 border-sky-500/40 text-sky-200'
                  : 'bg-sky-50 border-sky-200 text-sky-900'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-500" />
                  {syncStatus.message}
                </span>
                <span className="font-mono font-bold tabular-nums">{syncStatus.percent}%</span>
              </div>
              <div className={`h-1.5 rounded-full overflow-hidden ${isDark ? 'bg-sky-950' : 'bg-sky-200/70'}`}>
                <div
                  className="h-full bg-sky-500 transition-all duration-300"
                  style={{ width: `${Math.max(5, syncStatus.percent)}%` }}
                />
              </div>
            </div>
          )}

          {viewState === 'filters' && (
            <div className="space-y-4">
              {/* Rango de fechas */}
              <div className="space-y-2">
                <label className="text-xs font-bold flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-fc-500" /> Rango de fechas (mensajes coincidentes)
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setDateMode('range')}
                    className={`px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                      dateMode === 'range'
                        ? 'bg-fc-600 border-fc-600 text-white'
                        : isDark
                        ? 'bg-[#0F1318] border-[#30363D] text-slate-300 hover:border-slate-500'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    Rango personalizado
                  </button>
                  <button
                    type="button"
                    onClick={() => setDateMode('all')}
                    className={`px-3 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                      dateMode === 'all'
                        ? 'bg-fc-600 border-fc-600 text-white'
                        : isDark
                        ? 'bg-[#0F1318] border-[#30363D] text-slate-300 hover:border-slate-500'
                        : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    Todo el historial
                  </button>
                </div>

                {dateMode === 'range' && (
                  <div className="grid grid-cols-2 gap-2.5 pt-1">
                    <div>
                      <span className={`block text-[11px] mb-1 ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                        Desde
                      </span>
                      <input
                        type="date"
                        value={startDate}
                        onChange={(e) => setStartDate(e.target.value)}
                        className={`w-full rounded-xl border px-3 py-2 text-xs ${inputClass}`}
                      />
                    </div>
                    <div>
                      <span className={`block text-[11px] mb-1 ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                        Hasta
                      </span>
                      <input
                        type="date"
                        value={endDate}
                        onChange={(e) => setEndDate(e.target.value)}
                        className={`w-full rounded-xl border px-3 py-2 text-xs ${inputClass}`}
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Término de búsqueda */}
              <div className="space-y-2">
                <label className="text-xs font-bold flex items-center gap-1.5">
                  <Search className="w-3.5 h-3.5 text-fc-500" /> Filtrar por término (opcional)
                </label>
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="Ej: mayo, Mayorista (palabra completa sin tildes ni mayúsculas)"
                  className={`w-full rounded-xl border px-3 py-2 text-xs ${inputClass}`}
                />
                <p className={`text-[11px] ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                  Si lo dejas vacío, se extraerán todos los chats individuales con actividad en el rango.
                </p>

                {hasKeyword && (
                  <div className="pt-1 space-y-1.5">
                    <span className={`block text-[11px] font-semibold ${isDark ? 'text-slate-300' : 'text-slate-700'}`}>
                      Buscar coincidencia en:
                    </span>
                    <div className="grid grid-cols-3 gap-2">
                      {(
                        [
                          { id: 'received', label: 'Recibidos' },
                          { id: 'sent', label: 'Enviados' },
                          { id: 'both', label: 'Ambos' }
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setDirection(opt.id)}
                          className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                            direction === opt.id
                              ? 'bg-fc-600 border-fc-600 text-white'
                              : isDark
                              ? 'bg-[#0F1318] border-[#30363D] text-slate-300 hover:border-slate-500'
                              : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Toggle contactos agendados */}
              <div
                className={`rounded-xl border p-3 flex items-center justify-between gap-3 ${
                  isDark ? 'bg-[#0F1318] border-[#252B33]' : 'bg-slate-50 border-slate-200'
                }`}
              >
                <div className="space-y-0.5">
                  <p className="text-xs font-bold flex items-center gap-1.5">
                    <Filter className="w-3.5 h-3.5 text-fc-500" /> Incluir contactos agendados
                  </p>
                  <p className={`text-[11px] ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                    Si está desactivado, descarta contactos guardados en tu teléfono tanto en FCSender como en el Excel.
                  </p>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={includeSavedContacts}
                  onClick={() => setIncludeSavedContacts((prev) => !prev)}
                  className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer rounded-full border-2 border-transparent transition-colors ${
                    includeSavedContacts ? 'bg-fc-600' : isDark ? 'bg-slate-700' : 'bg-slate-300'
                  }`}
                >
                  <span
                    className={`pointer-events-none inline-block h-5 w-5 transform rounded-full bg-white shadow-sm transition-transform ${
                      includeSavedContacts ? 'translate-x-5' : 'translate-x-0'
                    }`}
                  />
                </button>
              </div>

              {extractError && (
                <p className="text-xs text-rose-500 font-semibold">{extractError}</p>
              )}

              <div className="pt-1 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={onClose}
                  className={`px-4 py-2 rounded-xl border text-xs font-semibold transition-colors ${
                    isDark
                      ? 'border-[#30363D] text-slate-300 hover:bg-[#1D232C]'
                      : 'border-slate-200 text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={isDisconnected}
                  onClick={() => void handleRunExtraction()}
                  className="px-4 py-2 rounded-xl bg-fc-600 hover:bg-fc-700 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-40 transition-colors"
                >
                  <Search className="w-3.5 h-3.5" />
                  Buscar leads
                </button>
              </div>
            </div>
          )}

          {viewState === 'extracting' && (
            <div className="py-8 flex flex-col items-center justify-center text-center space-y-4">
              <div className="relative w-28 h-28 flex items-center justify-center">
                <svg className="w-28 h-28 -rotate-90" viewBox="0 0 100 100">
                  <circle
                    cx="50"
                    cy="50"
                    r={circleRadius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="7"
                    className={isDark ? 'text-slate-800' : 'text-slate-200'}
                  />
                  <circle
                    cx="50"
                    cy="50"
                    r={circleRadius}
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="7"
                    strokeLinecap="round"
                    strokeDasharray={circleCircumference}
                    strokeDashoffset={strokeDashoffset}
                    className="text-fc-500 transition-all duration-200"
                  />
                </svg>
                <span className="absolute text-lg font-extrabold font-mono tabular-nums">
                  {extractPct}%
                </span>
              </div>
              <div className="space-y-1">
                <p className="text-sm font-bold">Analizando conversaciones...</p>
                <p className={`text-xs ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                  {extractStageText}
                </p>
              </div>
            </div>
          )}

          {viewState === 'results' && result && (
            <div className="space-y-4">
              <div
                className={`rounded-2xl border p-4 text-center space-y-2 ${
                  isDark ? 'bg-[#0F1318] border-[#252B33]' : 'bg-slate-50 border-slate-200'
                }`}
              >
                <CheckCircle2 className="w-9 h-9 text-fc-500 mx-auto" />
                <h3 className="text-base font-extrabold">Búsqueda completada</h3>
                <p className="text-2xl font-black tabular-nums text-fc-500">
                  {result.totalFound} lead{result.totalFound === 1 ? '' : 's'} encontrado{result.totalFound === 1 ? '' : 's'}
                </p>
                <div className={`text-[11px] space-y-1 ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                  <p>
                    {result.phoneCount} con número telefónico
                    {result.lidOnlyCount > 0 && (
                      <> · {result.lidOnlyCount} ID privado de WhatsApp (enviable en FCSender, omitido del Excel)</>
                    )}
                  </p>
                  {(result.excludedSavedCount > 0 || result.excludedBlacklistedCount > 0) && (
                    <p>
                      Descartados: {result.excludedSavedCount} agendado(s) · {result.excludedBlacklistedCount} en lista de exclusión
                    </p>
                  )}
                </div>
              </div>

              {addedToSenderInfo && (
                <div
                  className={`rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
                    isDark
                      ? 'bg-fc-950/40 border-fc-500/40 text-fc-300'
                      : 'bg-fc-50 border-fc-200 text-fc-800'
                  }`}
                >
                  Agregados a FCSender: {addedToSenderInfo.addedCount} lead(s).
                  {addedToSenderInfo.duplicateCount > 0 && (
                    <> ({addedToSenderInfo.duplicateCount} ya estaban en la lista y no se duplicaron.)</>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  disabled={result.totalFound === 0 || isSending}
                  onClick={handleAddToSender}
                  className="px-4 py-2.5 rounded-xl bg-fc-600 hover:bg-fc-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-40 transition-colors"
                >
                  <UserPlus className="w-4 h-4" />
                  Agregar a FCSender
                </button>
                <button
                  type="button"
                  disabled={result.phoneCount === 0 || isExportingExcel}
                  onClick={() => void handleExportExcel()}
                  className={`px-4 py-2.5 rounded-xl border text-xs font-bold inline-flex items-center justify-center gap-1.5 disabled:opacity-40 transition-colors ${
                    isDark
                      ? 'bg-[#1D232C] border-[#30363D] text-slate-100 hover:border-fc-500'
                      : 'bg-white border-slate-300 text-slate-800 hover:bg-slate-50'
                  }`}
                >
                  {isExportingExcel ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Download className="w-4 h-4" />
                  )}
                  Descargar base en excel
                </button>
              </div>

              {isSending && (
                <p className="text-[11px] text-amber-500 text-center font-semibold">
                  Hay una campaña en curso: puedes descargar el Excel, pero detén el envío para agregar leads a FCSender.
                </p>
              )}

              <div className="pt-1 text-center">
                <button
                  type="button"
                  onClick={handleNewSearch}
                  className="inline-flex items-center gap-1.5 text-xs font-semibold text-fc-600 dark:text-fc-400 hover:underline cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Iniciar nueva búsqueda
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

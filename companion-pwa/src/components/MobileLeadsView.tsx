import { useState } from 'react';
import * as XLSX from 'xlsx';
import { Download, Loader2, Search, UserPlus } from 'lucide-react';
import type {
  CompanionLiveState,
  RemoteLeadExtractAckData
} from '../../../src/shared/companionProtocol';
import type { LeadExtractionFilter, LeadMessageDirection } from '../../../src/shared/leadTypes';
import { companionFirebase } from '../services/firebaseClient';

interface MobileLeadsViewProps {
  pcUid: string;
  pcOnline: boolean;
  live: CompanionLiveState | null;
  onStagedToCampaign: () => Promise<void>;
  onToast: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

function todayIso(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function MobileLeadsView({
  pcUid,
  pcOnline,
  live,
  onStagedToCampaign,
  onToast
}: MobileLeadsViewProps) {
  const [dateMode, setDateMode] = useState<'range' | 'all'>('range');
  const [startDate, setStartDate] = useState(todayIso());
  const [endDate, setEndDate] = useState(todayIso());
  const [keyword, setKeyword] = useState('');
  const [direction, setDirection] = useState<LeadMessageDirection>('received');
  const [includeSavedContacts, setIncludeSavedContacts] = useState(false);

  const [extracting, setExtracting] = useState(false);
  const [staging, setStaging] = useState(false);
  const [result, setResult] = useState<RemoteLeadExtractAckData | null>(null);

  const waReady = live?.waStatus === 'READY';

  const handleExtract = async () => {
    setExtracting(true);
    try {
      const filter: LeadExtractionFilter = {
        dateMode,
        ...(dateMode === 'range' ? { startDate, endDate } : {}),
        ...(keyword.trim() ? { keyword: keyword.trim() } : {}),
        direction,
        includeSavedContacts
      };
      const ack = await companionFirebase.sendCommand(pcUid, 'extract-leads', { filter }, 30_000);
      const data = ack.data as RemoteLeadExtractAckData | undefined;
      if (!data) throw new Error('No se recibieron resultados de la PC.');
      setResult(data);
      onToast(`Se encontraron ${data.totalFound} lead(s).`, 'success');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Error extrayendo leads.', 'error');
    } finally {
      setExtracting(false);
    }
  };

  const handleStage = async () => {
    if (!result?.extractionId) return;
    setStaging(true);
    try {
      const ack = await companionFirebase.sendCommand(pcUid, 'stage-extracted-leads', {
        extractionId: result.extractionId
      });
      const added = (ack.data as { addedCount?: number } | undefined)?.addedCount ?? result.totalFound;
      await onStagedToCampaign();
      onToast(`Se enviaron ${added} lead(s) a la campaña.`, 'success');
    } catch (err: unknown) {
      onToast(err instanceof Error ? err.message : 'Error agregando leads.', 'error');
    } finally {
      setStaging(false);
    }
  };

  const handleDownloadExcel = async () => {
    if (!result) return;
    const rows = result.leads
      .filter((l) => Boolean(l.phone))
      .map((l) => ({
        Telefono: l.phone || '',
        Nombre: l.name || '',
        Fechas: (l.dates || []).join(', '),
        Mensajes: (l.requirements || []).join(' | ')
      }));
    if (rows.length === 0) {
      onToast('No hay leads con número telefónico resoluble para Excel.', 'error');
      return;
    }

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Leads');
    const out = XLSX.write(wb, { bookType: 'xlsx', type: 'array' }) as ArrayBuffer;
    const fileName = `Leads_FCSender_${todayIso()}.xlsx`;
    const blob = new Blob([out], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });

    try {
      const file = new File([blob], fileName, { type: blob.type });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: fileName });
        return;
      }
    } catch {
      // fallback to download link
    }

    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="space-y-4 pb-6 w-full min-w-0">
      <section className="rounded-2xl bg-white dark:bg-[#12161C] border border-slate-200/90 dark:border-[#252B33] p-4 space-y-3.5 shadow-xs">
        <div>
          <h2 className="text-sm font-bold">Extraer Leads desde WhatsApp PC</h2>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Filtra conversaciones indexadas en tu PC por fecha y palabra clave.
          </p>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={() => setDateMode('range')}
            className={`py-2 rounded-xl text-xs font-bold border ${
              dateMode === 'range'
                ? 'bg-fc-600 text-white border-fc-600'
                : 'bg-slate-50 dark:bg-[#171C23] border-slate-200 dark:border-[#2C333D]'
            }`}
          >
            Rango de fechas
          </button>
          <button
            type="button"
            onClick={() => setDateMode('all')}
            className={`py-2 rounded-xl text-xs font-bold border ${
              dateMode === 'all'
                ? 'bg-fc-600 text-white border-fc-600'
                : 'bg-slate-50 dark:bg-[#171C23] border-slate-200 dark:border-[#2C333D]'
            }`}
          >
            Todo el historial
          </button>
        </div>

        {dateMode === 'range' && (
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Desde</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] text-slate-500 mb-1">Hasta</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl border border-slate-300 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-xs"
              />
            </div>
          </div>
        )}

        <div>
          <label className="block text-[11px] text-slate-500 mb-1">Palabra clave (opcional)</label>
          <input
            type="text"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="Ej: precio, info, cotización..."
            className="w-full px-3 py-2.5 rounded-xl border border-slate-300 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-xs"
          />
        </div>

        <div className="grid grid-cols-3 gap-1.5">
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
              className={`py-2 rounded-xl text-[11px] font-bold border ${
                direction === opt.id
                  ? 'bg-fc-600/15 text-fc-700 dark:text-fc-400 border-fc-500/40'
                  : 'bg-slate-50 dark:bg-[#171C23] border-slate-200 dark:border-[#2C333D] text-slate-600 dark:text-slate-300'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <label className="flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300 select-none">
          <input
            type="checkbox"
            checked={includeSavedContacts}
            onChange={(e) => setIncludeSavedContacts(e.target.checked)}
            className="rounded accent-fc-600"
          />
          <span>Incluir contactos ya agendados</span>
        </label>

        <button
          type="button"
          disabled={!pcOnline || !waReady || extracting}
          onClick={() => void handleExtract()}
          className="w-full py-3.5 rounded-2xl bg-fc-600 hover:bg-fc-700 disabled:opacity-40 text-white font-bold text-sm flex items-center justify-center gap-2"
        >
          {extracting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
          <span>{extracting ? 'Extrayendo en PC...' : 'Extraer Leads'}</span>
        </button>
      </section>

      {result && (
        <section className="rounded-2xl bg-white dark:bg-[#12161C] border border-slate-200/90 dark:border-[#252B33] p-4 space-y-3 shadow-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">Resultados ({result.totalFound})</h3>
            <span className="text-[11px] text-slate-500">
              {result.phoneCount} tel · {result.lidOnlyCount} LID
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              disabled={!pcOnline || staging || result.totalFound === 0 || Boolean(live?.isSending)}
              onClick={() => void handleStage()}
              className="py-3 rounded-xl bg-fc-600 text-white text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              {staging ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
              <span>Enviar a Campaña</span>
            </button>

            <button
              type="button"
              disabled={result.phoneCount === 0}
              onClick={() => void handleDownloadExcel()}
              className="py-3 rounded-xl border border-slate-300 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-xs font-bold flex items-center justify-center gap-1.5 disabled:opacity-40"
            >
              <Download className="w-4 h-4 text-fc-600 dark:text-fc-400" />
              <span>Descargar Excel</span>
            </button>
          </div>

          {result.leads.length > 0 && (
            <div className="max-h-60 overflow-y-auto divide-y divide-slate-100 dark:divide-[#1F252E] border-t border-slate-100 dark:border-[#1F252E] pt-1">
              {result.leads.slice(0, 30).map((lead) => (
                <div key={lead.targetId} className="py-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold truncate">{lead.phone || lead.targetId}</span>
                    <span className="text-[11px] text-slate-500 truncate">{lead.name}</span>
                  </div>
                  {lead.requirements?.[0] && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                      {lead.requirements[0]}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

import { useCallback, useEffect, useState } from 'react';
import {
  LogOut,
  Moon,
  Send,
  Sun,
  UserSearch,
  Wifi,
  WifiOff
} from 'lucide-react';
import type { ContactItem } from '../../src/shared/campaignTypes';
import {
  COMPANION_PROTOCOL_VERSION,
  OFFLINE_THRESHOLD_MS,
  type CompanionDraftMeta,
  type CompanionLiveState
} from '../../src/shared/companionProtocol';
import { companionFirebase, type PairedSessionInfo } from './services/firebaseClient';
import { PairingSplash } from './components/PairingSplash';
import { MobileCampaignView } from './components/MobileCampaignView';
import { MobileLeadsView } from './components/MobileLeadsView';

type MobileTab = 'campaign' | 'leads';

export default function App() {
  const [isDark, setIsDark] = useState<boolean>(() => localStorage.getItem('fcs_pwa_theme') === 'dark');
  const [session, setSession] = useState<PairedSessionInfo | null>(() => companionFirebase.getSavedSession());
  const [revokedReason, setRevokedReason] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<MobileTab>('campaign');

  const [live, setLive] = useState<CompanionLiveState | null>(null);
  const [draft, setDraft] = useState<CompanionDraftMeta | null>(null);
  const [contacts, setContacts] = useState<ContactItem[]>([]);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' | 'info' } | null>(null);

  const showToast = useCallback((msg: string, type: 'success' | 'error' | 'info' = 'info') => {
    setToast({ msg, type });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    localStorage.setItem('fcs_pwa_theme', isDark ? 'dark' : 'light');
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 10_000);
    return () => clearInterval(t);
  }, []);

  const refreshDraft = useCallback(async () => {
    if (!session) return;
    try {
      const [meta, items] = await Promise.all([
        companionFirebase.fetchDraftMeta(session.pcUid),
        companionFirebase.fetchDraftContacts(session.pcUid)
      ]);
      if (meta) setDraft(meta);
      setContacts(items);
    } catch {
      // ignore transient offline read
    }
  }, [session]);

  useEffect(() => {
    if (!session || !companionFirebase.isConfigured()) return;
    let active = true;
    let unsub: (() => void) | null = null;

    void companionFirebase
      .ensureSignedIn()
      .then(() => {
        if (!active) return;
        void refreshDraft();
        unsub = companionFirebase.subscribeLive(
          session.pcUid,
          (data) => {
            setLive(data);
          },
          () => {
            setSession(null);
            setLive(null);
            setDraft(null);
            setContacts([]);
            setRevokedReason('La sesión fue desvinculada desde la PC. Genera un nuevo código para volver a conectar.');
          }
        );
      })
      .catch(() => {
        // ignore
      });

    return () => {
      active = false;
      unsub?.();
    };
  }, [session, refreshDraft]);

  // Refrescar borrador cuando la PC incrementa draftRev
  useEffect(() => {
    if (live && draft && live.draftRev > draft.rev) {
      void refreshDraft();
    } else if (live && !draft) {
      void refreshDraft();
    }
  }, [live?.draftRev, draft?.rev, live, draft, refreshDraft]);

  const handlePair = async (code: string) => {
    setRevokedReason(null);
    const paired = await companionFirebase.claimPairingCode(code);
    setSession(paired);
    showToast(`Vinculado con ${paired.hostName}`, 'success');
  };

  const handleDisconnectLocal = () => {
    companionFirebase.clearSession();
    setSession(null);
    setLive(null);
    setDraft(null);
    setContacts([]);
  };

  if (!session) {
    return (
      <PairingSplash
        configured={companionFirebase.isConfigured()}
        onPair={handlePair}
        externalError={revokedReason}
      />
    );
  }

  const pcOnline = Boolean(
    live?.online &&
      typeof live.lastSeenAt === 'number' &&
      nowMs - live.lastSeenAt <= OFFLINE_THRESHOLD_MS
  );
  const waReady = live?.waStatus === 'READY';
  const versionMismatch =
    live?.protocolVersion !== undefined && live.protocolVersion !== COMPANION_PROTOCOL_VERSION;

  return (
    <div className="h-[100dvh] w-full max-w-[100vw] overflow-x-hidden flex flex-col bg-[#F4F6F8] dark:bg-[#0D1117] text-slate-900 dark:text-slate-100">
      {/* Header compacto */}
      <header className="shrink-0 bg-white dark:bg-[#12161C] border-b border-slate-200/90 dark:border-[#252B33] px-4 py-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <img src="/fc-logo.png" alt="FCSender" className="w-8 h-8 rounded-xl shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <span className="text-sm font-extrabold truncate">FCSender</span>
              <span
                className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full ${
                  pcOnline
                    ? 'bg-fc-50 dark:bg-fc-500/15 text-fc-700 dark:text-fc-400'
                    : 'bg-rose-50 dark:bg-rose-500/15 text-rose-600 dark:text-rose-400'
                }`}
              >
                {pcOnline ? <Wifi className="w-3 h-3" /> : <WifiOff className="w-3 h-3" />}
                {pcOnline ? 'PC En línea' : 'PC Apagada'}
              </span>
            </div>
            <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
              {waReady
                ? `WhatsApp · +${live?.waPhone || 'Conectado'}`
                : pcOnline
                  ? 'WhatsApp desconectado en PC'
                  : session.hostName}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setIsDark((d) => !d)}
            className="p-2 rounded-xl border border-slate-200 dark:border-[#252B33] text-slate-600 dark:text-slate-300"
            aria-label="Cambiar tema"
          >
            {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          <button
            type="button"
            onClick={handleDisconnectLocal}
            className="p-2 rounded-xl border border-slate-200 dark:border-[#252B33] text-slate-600 dark:text-slate-300"
            aria-label="Desconectar este teléfono"
            title="Salir"
          >
            <LogOut className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Banners informativos */}
      {!pcOnline && (
        <div className="shrink-0 bg-amber-50 dark:bg-amber-500/15 border-b border-amber-200 dark:border-amber-500/30 px-4 py-2 text-[11px] font-medium text-amber-800 dark:text-amber-200">
          La PC madre no responde. Enciende tu PC y abre FCSender para enviar campañas o extraer leads.
        </div>
      )}
      {versionMismatch && (
        <div className="shrink-0 bg-rose-50 dark:bg-rose-500/15 border-b border-rose-200 dark:border-rose-500/30 px-4 py-2 text-[11px] font-medium text-rose-700 dark:text-rose-200">
          Actualiza FCSender PC o recarga esta app para mantener la compatibilidad.
        </div>
      )}

      {/* Contenido scrollable vertical únicamente */}
      <main className="flex-1 overflow-y-auto overflow-x-hidden px-4 pt-4">
        <div className="w-full max-w-md mx-auto">
          {activeTab === 'campaign' ? (
            <MobileCampaignView
              pcUid={session.pcUid}
              pcOnline={pcOnline}
              live={live}
              draft={draft}
              contacts={contacts}
              onRefreshDraft={refreshDraft}
              onToast={showToast}
            />
          ) : (
            <MobileLeadsView
              pcUid={session.pcUid}
              pcOnline={pcOnline}
              live={live}
              onStagedToCampaign={async () => {
                await refreshDraft();
                setActiveTab('campaign');
              }}
              onToast={showToast}
            />
          )}
        </div>
      </main>

      {/* Toast flotante */}
      {toast && (
        <div className="fixed bottom-20 left-4 right-4 z-40 flex justify-center pointer-events-none">
          <div
            className={`px-4 py-2.5 rounded-2xl text-xs font-bold shadow-lg max-w-sm text-center ${
              toast.type === 'error'
                ? 'bg-rose-600 text-white'
                : toast.type === 'success'
                  ? 'bg-fc-600 text-white'
                  : 'bg-slate-900 dark:bg-slate-800 text-white'
            }`}
          >
            {toast.msg}
          </div>
        </div>
      )}

      {/* Barra inferior de 2 pestañas (Campaña y Extraer Leads) */}
      <nav
        aria-label="Navegación móvil"
        className="shrink-0 bg-white dark:bg-[#12161C] border-t border-slate-200/90 dark:border-[#252B33] grid grid-cols-2 px-3 py-2"
      >
        <button
          type="button"
          onClick={() => setActiveTab('campaign')}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-bold gap-1 ${
            activeTab === 'campaign'
              ? 'text-fc-600 dark:text-fc-400 bg-fc-50 dark:bg-fc-500/10'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <Send className="w-5 h-5" />
          <span>Campaña</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('leads')}
          className={`flex flex-col items-center justify-center py-1.5 rounded-xl text-[11px] font-bold gap-1 ${
            activeTab === 'leads'
              ? 'text-fc-600 dark:text-fc-400 bg-fc-50 dark:bg-fc-500/10'
              : 'text-slate-500 dark:text-slate-400'
          }`}
        >
          <UserSearch className="w-5 h-5" />
          <span>Extraer Leads</span>
        </button>
      </nav>
    </div>
  );
}

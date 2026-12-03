import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  KeyRound,
  QrCode,
  RefreshCw,
  ShieldAlert,
  Smartphone,
  Unlink,
  Wifi,
  WifiOff
} from 'lucide-react';
import type { CompanionPairingState, ToastItem } from '../types';

interface RemoteLinkViewProps {
  status: CompanionPairingState;
  onGenerateCode: () => Promise<void>;
  onRevokePhone: () => Promise<void>;
  isGenerating: boolean;
  isRevoking: boolean;
  onOpenExternal: (url: string) => void;
  onNotify: (title: string, message?: string, type?: ToastItem['type']) => void;
  isDark: boolean;
}

export function RemoteLinkView({
  status,
  onGenerateCode,
  onRevokePhone,
  isGenerating,
  isRevoking,
  onOpenExternal,
  onNotify,
  isDark
}: RemoteLinkViewProps) {
  const [showQr, setShowQr] = useState(false);
  const [remainingSec, setRemainingSec] = useState(0);

  useEffect(() => {
    if (!status.activeCodeExpiresAt) {
      setRemainingSec(0);
      return;
    }
    const update = () => {
      const diff = Math.max(0, Math.ceil((status.activeCodeExpiresAt! - Date.now()) / 1000));
      setRemainingSec(diff);
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [status.activeCodeExpiresAt]);

  const cardClass = isDark
    ? 'bg-[#12161C] border-[#252B33] text-slate-100'
    : 'bg-white border-slate-200/90 text-slate-900 shadow-xs';
  const subSurfaceClass = isDark
    ? 'bg-[#171C23] border-[#252B33]'
    : 'bg-slate-50/90 border-slate-200/80';

  const isPaired = Boolean(status.paired && status.pairedPhoneUid);
  const hasCode = Boolean(status.activeCode && remainingSec > 0);

  const handleCopyCode = async () => {
    if (!status.activeCode) return;
    try {
      await navigator.clipboard.writeText(status.activeCode);
      onNotify('Código copiado', 'Ingrésalo en la app móvil de FCSender.', 'success');
    } catch {
      onNotify('No se pudo copiar', 'Copia el código manualmente.', 'warn');
    }
  };

  const formatCountdown = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${m}:${String(s).padStart(2, '0')}`;
  };

  return (
    <div className="space-y-5 max-w-3xl">
      {/* Estado general */}
      <section className={`rounded-2xl border p-5 space-y-4 ${cardClass}`}>
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-3">
            <div
              className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                isPaired
                  ? 'bg-fc-600 text-white'
                  : isDark
                    ? 'bg-[#1B212A] text-slate-300'
                    : 'bg-slate-100 text-slate-600'
              }`}
            >
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-bold">Control Remoto desde el Celular</h2>
              <p className={`text-xs mt-0.5 ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                Vincula un único teléfono (1 PC – 1 Celular) para gestionar campañas y extraer leads desde cualquier red.
              </p>
            </div>
          </div>

          <span
            className={`inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-full border shrink-0 ${
              isPaired
                ? status.bridgeConnected
                  ? isDark
                    ? 'bg-fc-500/15 text-fc-400 border-fc-500/30'
                    : 'bg-fc-50 text-fc-700 border-fc-200'
                  : isDark
                    ? 'bg-amber-500/15 text-amber-300 border-amber-500/30'
                    : 'bg-amber-50 text-amber-700 border-amber-200'
                : isDark
                  ? 'bg-slate-800 text-slate-300 border-slate-700'
                  : 'bg-slate-100 text-slate-600 border-slate-200'
            }`}
          >
            {isPaired ? (
              status.bridgeConnected ? (
                <>
                  <Wifi className="w-3.5 h-3.5" /> Vinculado y en línea
                </>
              ) : (
                <>
                  <WifiOff className="w-3.5 h-3.5" /> Reconectando...
                </>
              )
            ) : (
              'Sin dispositivo vinculado'
            )}
          </span>
        </div>

        {!status.configured && (
          <div
            className={`rounded-xl border p-3.5 flex items-start gap-2.5 text-xs ${
              isDark
                ? 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                : 'bg-amber-50 border-amber-200 text-amber-800'
            }`}
          >
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">Servicio remoto pendiente de configuración</p>
              <p className="mt-0.5 opacity-90">
                Esta compilación aún no tiene las credenciales públicas del proyecto Firebase Realtime Database.
              </p>
            </div>
          </div>
        )}

        {isPaired ? (
          <div className={`rounded-xl border p-4 flex flex-wrap items-center justify-between gap-4 ${subSurfaceClass}`}>
            <div className="flex items-center gap-3 min-w-0">
              <CheckCircle2 className="w-5 h-5 text-fc-500 shrink-0" />
              <div className="min-w-0">
                <p className="text-xs font-bold truncate">
                  {status.pairedDeviceLabel || 'Celular vinculado'}
                </p>
                <p className={`text-[11px] mt-0.5 ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                  Vinculado el{' '}
                  {status.pairedAt ? new Date(status.pairedAt).toLocaleString() : 'recientemente'} · Sesión persistente
                </p>
              </div>
            </div>

            <button
              type="button"
              disabled={isRevoking}
              onClick={() => void onRevokePhone()}
              className="px-3.5 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-50 text-white text-xs font-bold flex items-center gap-1.5 transition-colors"
            >
              <Unlink className="w-3.5 h-3.5" />
              <span>{isRevoking ? 'Desvinculando...' : 'Desvincular celular'}</span>
            </button>
          </div>
        ) : (
          <div className={`rounded-xl border p-4 space-y-4 ${subSurfaceClass}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-bold">Vincular un teléfono</p>
                <p className={`text-[11px] mt-0.5 ${isDark ? 'text-slate-400' : 'text-slate-600'}`}>
                  Genera un código temporal de 3 minutos para ingresarlo en la PWA móvil o escanear el QR.
                </p>
              </div>

              <button
                type="button"
                disabled={!status.configured || isGenerating}
                onClick={() => void onGenerateCode()}
                className="px-4 py-2 rounded-xl bg-fc-600 hover:bg-fc-700 disabled:opacity-40 text-white text-xs font-bold flex items-center gap-2 transition-colors"
              >
                {isGenerating ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <KeyRound className="w-3.5 h-3.5" />
                )}
                <span>{hasCode ? 'Generar nuevo código' : 'Generar código de vinculación'}</span>
              </button>
            </div>

            {hasCode && status.activeCode && (
              <div
                className={`rounded-xl border p-4 space-y-4 ${
                  isDark ? 'bg-[#12161C] border-[#252B33]' : 'bg-white border-slate-200'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className={`text-[11px] uppercase tracking-wider font-bold ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                      Código temporal (expira en {formatCountdown(remainingSec)})
                    </p>
                    <div className="mt-1 flex items-center gap-3">
                      <span className="font-mono text-2xl font-extrabold tracking-[0.18em] text-fc-600 dark:text-fc-400 select-all">
                        {status.activeCode}
                      </span>
                      <button
                        type="button"
                        onClick={() => void handleCopyCode()}
                        className={`p-2 rounded-lg border text-xs transition-colors ${
                          isDark
                            ? 'bg-[#171C23] border-[#252B33] text-slate-300 hover:text-white'
                            : 'bg-slate-50 border-slate-200 text-slate-600 hover:text-slate-900'
                        }`}
                        title="Copiar código"
                      >
                        <Copy className="w-4 h-4" />
                      </button>
                    </div>
                  </div>

                  {status.qrDataUrl && (
                    <button
                      type="button"
                      onClick={() => setShowQr((v) => !v)}
                      className={`px-3 py-2 rounded-xl border text-xs font-semibold flex items-center gap-1.5 transition-colors ${
                        isDark
                          ? 'bg-[#171C23] border-[#252B33] text-slate-200 hover:bg-[#1E252F]'
                          : 'bg-slate-50 border-slate-200 text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <QrCode className="w-4 h-4 text-fc-500" />
                      <span>{showQr ? 'Ocultar QR' : 'Mostrar QR'}</span>
                    </button>
                  )}
                </div>

                {showQr && status.qrDataUrl && (
                  <div className="flex flex-col items-center pt-2 border-t border-slate-200/60 dark:border-[#252B33]">
                    <div className="p-3 bg-white rounded-2xl border border-slate-200 shadow-xs">
                      <img
                        src={status.qrDataUrl}
                        alt="QR de vinculación remota"
                        className="w-48 h-48 block"
                      />
                    </div>
                    <p className={`text-[11px] mt-2 text-center ${isDark ? 'text-slate-400' : 'text-slate-500'}`}>
                      Escanea este QR desde la pantalla inicial de la PWA móvil con "Conectar vía QR".
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {status.pwaUrl && (
          <div className="flex items-center justify-between gap-3 pt-1 text-xs">
            <span className={isDark ? 'text-slate-400' : 'text-slate-600'}>
              App móvil PWA:{' '}
              <span className="font-mono font-semibold text-fc-600 dark:text-fc-400">{status.pwaUrl}</span>
            </span>
            <button
              type="button"
              onClick={() => onOpenExternal(status.pwaUrl!)}
              className={`inline-flex items-center gap-1 font-semibold hover:underline ${
                isDark ? 'text-fc-400' : 'text-fc-600'
              }`}
            >
              <span>Abrir enlace</span>
              <ExternalLink className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </section>

      {/* Notas de funcionamiento */}
      <section className={`rounded-2xl border p-5 space-y-2.5 text-xs ${cardClass}`}>
        <h3 className="font-bold text-xs uppercase tracking-wider text-slate-500 dark:text-slate-400">
          Cómo funciona
        </h3>
        <ul className={`space-y-1.5 list-disc pl-4 leading-relaxed ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
          <li>La PC debe permanecer encendida y con FCSender abierto para ejecutar envíos y extraer leads.</li>
          <li>Si cierras la sesión desde aquí, el celular perderá acceso de inmediato hasta generar un nuevo código.</li>
          <li>Puedes pausar o detener una campaña en curso tanto desde la PC como desde el celular.</li>
        </ul>
      </section>
    </div>
  );
}

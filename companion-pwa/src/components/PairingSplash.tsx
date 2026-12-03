import { useEffect, useState } from 'react';
import { KeyRound, Loader2, QrCode, ShieldAlert } from 'lucide-react';
import { normalizePairingCode } from '../../../src/shared/companionProtocol';
import { QrScannerModal } from './QrScannerModal';

interface PairingSplashProps {
  configured: boolean;
  onPair: (code: string) => Promise<void>;
  externalError?: string | null;
}

function formatCodeInput(raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  if (clean.length > 4) {
    return `${clean.slice(0, 4)}-${clean.slice(4)}`;
  }
  return clean;
}

export function PairingSplash({ configured, onPair, externalError }: PairingSplashProps) {
  const [code, setCode] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get('code');
    if (fromUrl) {
      const normalized = normalizePairingCode(fromUrl);
      if (normalized) {
        setCode(normalized);
        window.history.replaceState({}, '', window.location.pathname);
      }
    }
  }, []);

  const submitCode = async (rawCode: string) => {
    const normalized = normalizePairingCode(rawCode);
    if (!normalized) {
      setError('Ingresa un código válido de 8 caracteres (ej: ABCD-2345).');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await onPair(normalized);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'No se pudo vincular con la PC.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] w-full flex flex-col items-center justify-center px-5 py-8 bg-[#F4F6F8] dark:bg-[#0D1117]">
      <div className="w-full max-w-sm rounded-3xl bg-white dark:bg-[#12161C] border border-slate-200/90 dark:border-[#252B33] p-6 shadow-sm space-y-6">
        <div className="flex flex-col items-center text-center space-y-2.5">
          <img
            src="/fc-logo.png"
            alt="FCSender"
            className="w-16 h-16 rounded-2xl shadow-sm ring-1 ring-black/5"
          />
          <div>
            <h1 className="text-xl font-extrabold tracking-tight text-slate-900 dark:text-white">
              FCSender <span className="text-fc-600 dark:text-fc-400">Companion</span>
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
              Vincula este teléfono con tu PC para controlar campañas y extraer leads.
            </p>
          </div>
        </div>

        {!configured && (
          <div className="rounded-2xl bg-amber-50 dark:bg-amber-500/10 border border-amber-200 dark:border-amber-500/30 p-3.5 flex items-start gap-2.5 text-xs text-amber-800 dark:text-amber-200">
            <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
            <span>El servicio Firebase aún no está configurado en esta compilación.</span>
          </div>
        )}

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitCode(code);
          }}
          className="space-y-4"
        >
          <div className="space-y-1.5">
            <label
              htmlFor="pairing-code-input"
              className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400"
            >
              Código de vinculación
            </label>
            <input
              id="pairing-code-input"
              type="text"
              inputMode="text"
              autoCapitalize="characters"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              placeholder="XXXX-XXXX"
              value={code}
              onChange={(e) => {
                setCode(formatCodeInput(e.target.value));
                if (error) setError(null);
              }}
              className="w-full text-center font-mono text-2xl font-extrabold tracking-[0.2em] py-3.5 px-4 rounded-2xl border border-slate-300 dark:border-[#2C333D] bg-slate-50 dark:bg-[#171C23] text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-fc-500"
            />
          </div>

          {(error || externalError) && (
            <p className="text-xs font-medium text-rose-600 dark:text-rose-400 text-center">
              {error || externalError}
            </p>
          )}

          <button
            type="submit"
            disabled={!configured || loading || code.replace(/[^A-Z0-9]/g, '').length < 8}
            className="w-full py-3.5 rounded-2xl bg-fc-600 hover:bg-fc-700 active:scale-[0.99] disabled:opacity-40 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-xs transition-all"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <KeyRound className="w-4 h-4" />}
            <span>{loading ? 'Vinculando...' : 'Conectar con PC'}</span>
          </button>
        </form>

        <div className="pt-1 text-center">
          <button
            type="button"
            disabled={!configured || loading}
            onClick={() => setScannerOpen(true)}
            className="inline-flex items-center gap-1.5 text-sm font-semibold text-fc-600 dark:text-fc-400 hover:underline disabled:opacity-40"
          >
            <QrCode className="w-4 h-4" />
            <span>Conectar vía QR</span>
          </button>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-3 leading-relaxed">
            En FCSender PC abre <strong>Vinculación remota</strong> en el menú lateral para obtener tu código o QR.
          </p>
        </div>
      </div>

      <QrScannerModal
        open={scannerOpen}
        onClose={() => setScannerOpen(false)}
        onDetected={(detectedCode) => {
          setScannerOpen(false);
          setCode(detectedCode);
          void submitCode(detectedCode);
        }}
      />
    </div>
  );
}

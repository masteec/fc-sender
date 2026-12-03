import { useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import { CameraOff, X } from 'lucide-react';
import { normalizePairingCode } from '../../../src/shared/companionProtocol';

interface QrScannerModalProps {
  open: boolean;
  onClose: () => void;
  onDetected: (code: string) => void;
}

function extractCodeFromQr(rawValue: string): string | null {
  const trimmed = (rawValue || '').trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    const param = url.searchParams.get('code');
    if (param) {
      const norm = normalizePairingCode(param);
      if (norm) return norm;
    }
  } catch {
    // not a URL
  }
  return normalizePairingCode(trimmed);
}

export function QrScannerModal({ open, onClose, onDetected }: QrScannerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    let stream: MediaStream | null = null;
    let rafId = 0;

    const stopStream = () => {
      if (rafId) cancelAnimationFrame(rafId);
      if (stream) {
        for (const track of stream.getTracks()) {
          track.stop();
        }
        stream = null;
      }
    };

    const handleVisibility = () => {
      if (document.hidden) {
        stopStream();
        onClose();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const start = async () => {
      setError(null);
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('Tu navegador no permite acceso a la cámara. Ingresa el código manualmente.');
        return;
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } },
          audio: false
        });
        if (!active) {
          stopStream();
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play();

        type BarcodeDetectorCtor = new (opts: { formats: string[] }) => {
          detect: (source: HTMLVideoElement) => Promise<Array<{ rawValue?: string }>>;
        };
        const Detector = (window as unknown as { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
        const detector = Detector ? new Detector({ formats: ['qr_code'] }) : null;

        const tick = async () => {
          if (!active || !videoRef.current) return;
          const v = videoRef.current;
          if (v.readyState >= 2 && v.videoWidth > 0 && v.videoHeight > 0) {
            try {
              if (detector) {
                const barcodes = await detector.detect(v);
                for (const b of barcodes) {
                  const code = extractCodeFromQr(b.rawValue || '');
                  if (code) {
                    stopStream();
                    onDetected(code);
                    return;
                  }
                }
              } else {
                const canvas = canvasRef.current;
                if (canvas) {
                  canvas.width = v.videoWidth;
                  canvas.height = v.videoHeight;
                  const ctx = canvas.getContext('2d', { willReadFrequently: true });
                  if (ctx) {
                    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
                    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
                    const qr = jsQR(imgData.data, imgData.width, imgData.height);
                    if (qr?.data) {
                      const code = extractCodeFromQr(qr.data);
                      if (code) {
                        stopStream();
                        onDetected(code);
                        return;
                      }
                    }
                  }
                }
              }
            } catch {
              // ignore single frame error
            }
          }
          rafId = requestAnimationFrame(() => {
            void tick();
          });
        };

        rafId = requestAnimationFrame(() => {
          void tick();
        });
      } catch {
        setError('No se pudo abrir la cámara. Verifica los permisos o ingresa el código manualmente.');
      }
    };

    void start();

    return () => {
      active = false;
      document.removeEventListener('visibilitychange', handleVisibility);
      stopStream();
    };
  }, [open, onClose, onDetected]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/90 flex flex-col items-center justify-between p-5 safe-area-inset">
      <div className="w-full max-w-sm flex items-center justify-between text-white">
        <span className="text-sm font-bold">Escanear QR de FCSender PC</span>
        <button
          type="button"
          onClick={onClose}
          className="p-2 rounded-full bg-white/10 active:bg-white/20"
          aria-label="Cerrar escáner"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <div className="w-full max-w-sm flex-1 flex flex-col items-center justify-center gap-4">
        {error ? (
          <div className="w-full rounded-2xl bg-[#161B22] border border-slate-700 p-6 text-center space-y-3">
            <CameraOff className="w-10 h-10 text-amber-400 mx-auto" />
            <p className="text-sm text-slate-200">{error}</p>
            <button
              type="button"
              onClick={onClose}
              className="w-full py-2.5 rounded-xl bg-fc-600 text-white text-sm font-bold"
            >
              Ingresar código manualmente
            </button>
          </div>
        ) : (
          <>
            <div className="relative w-full aspect-square max-w-[300px] rounded-3xl overflow-hidden border-2 border-fc-500 shadow-lg bg-black">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full h-full object-cover"
              />
              <div className="pointer-events-none absolute inset-6 border-2 border-white/60 rounded-2xl" />
            </div>
            <p className="text-xs text-slate-300 text-center max-w-xs">
              Apunta la cámara al código QR que aparece en <strong>Vinculación remota</strong> en tu PC.
            </p>
          </>
        )}
      </div>

      <canvas ref={canvasRef} className="hidden" />
      <div className="h-4" />
    </div>
  );
}

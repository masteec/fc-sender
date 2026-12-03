import { MAX_DIRECT_IMAGE_BYTES } from '../../../src/shared/companionProtocol';

export interface CompressedImageResult {
  base64: string;
  mimeType: string;
  fileName: string;
  sizeBytes: number;
  previewDataUrl: string;
}

const TARGET_MAX_BYTES = 900_000;
const MAX_DIMENSION = 1280;

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('No se pudo leer la imagen seleccionada.'));
    reader.readAsDataURL(file);
  });
}

function loadHtmlImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('No se pudo decodificar la imagen.'));
    img.src = src;
  });
}

function estimateBase64Bytes(base64: string): number {
  const clean = base64.replace(/^data:[^;]+;base64,/, '');
  return Math.floor((clean.length * 3) / 4);
}

export async function prepareDirectImageUpload(file: File): Promise<CompressedImageResult> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Selecciona un archivo de imagen (JPG, PNG o WebP).');
  }

  // Si ya es JPG/PNG/WebP pequeño (<= 900 KB), se envía directo sin re-comprimir
  if (file.size <= TARGET_MAX_BYTES && (file.type === 'image/jpeg' || file.type === 'image/jpg')) {
    const dataUrl = await readFileAsDataUrl(file);
    const base64 = dataUrl.split(';base64,')[1] || '';
    return {
      base64,
      mimeType: 'image/jpeg',
      fileName: file.name || `IMG_${Date.now()}.jpg`,
      sizeBytes: file.size,
      previewDataUrl: dataUrl
    };
  }

  const rawDataUrl = await readFileAsDataUrl(file);
  const img = await loadHtmlImage(rawDataUrl);

  let width = img.naturalWidth || img.width;
  let height = img.naturalHeight || img.height;
  if (width > MAX_DIMENSION || height > MAX_DIMENSION) {
    const scale = Math.min(MAX_DIMENSION / width, MAX_DIMENSION / height);
    width = Math.max(1, Math.round(width * scale));
    height = Math.max(1, Math.round(height * scale));
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas no disponible en este navegador.');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(img, 0, 0, width, height);

  let quality = 0.82;
  let dataUrl = canvas.toDataURL('image/jpeg', quality);
  let bytes = estimateBase64Bytes(dataUrl);

  while (bytes > MAX_DIRECT_IMAGE_BYTES && quality > 0.45) {
    quality = Math.max(0.45, quality - 0.12);
    dataUrl = canvas.toDataURL('image/jpeg', quality);
    bytes = estimateBase64Bytes(dataUrl);
  }

  if (bytes > MAX_DIRECT_IMAGE_BYTES) {
    throw new Error(
      'La imagen sigue pesando más de 1.1 MB tras comprimir. Usa la opción "Enviar desde WhatsApp".'
    );
  }

  const baseName = (file.name || `IMG_${Date.now()}`).replace(/\.[^.]+$/, '');
  return {
    base64: dataUrl.split(';base64,')[1] || '',
    mimeType: 'image/jpeg',
    fileName: `${baseName}.jpg`,
    sizeBytes: bytes,
    previewDataUrl: dataUrl
  };
}

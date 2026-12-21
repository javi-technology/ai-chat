import {
  ACCEPTED_IMAGE_TYPES,
  MAX_GENERATED_IMAGE_BYTES,
  type AcceptedImageType,
} from '@ai-chat/shared';
import { matchesSignature } from './images';

export interface GeneratedImage {
  mimeType: AcceptedImageType;
  width: number;
  height: number;
}

type Size = { width: number; height: number } | null;

function pngSize(bytes: Buffer): Size {
  if (bytes.length < 24 || bytes.toString('ascii', 12, 16) !== 'IHDR') return null;
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

/** Marcadores SOF do JPEG (exceto DHT, JPG e DAC), onde ficam as dimensões. */
const SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function jpegSize(bytes: Buffer): Size {
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    const marker = bytes[offset + 1] ?? 0;
    // Preenchimento entre segmentos.
    if (marker === 0xff) {
      offset += 1;
      continue;
    }
    const length = bytes.readUInt16BE(offset + 2);
    if (SOF_MARKERS.has(marker)) {
      if (offset + 9 > bytes.length) return null;
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    if (length < 2) return null;
    offset += 2 + length;
  }
  return null;
}

function webpSize(bytes: Buffer): Size {
  if (bytes.length < 30) return null;
  const chunk = bytes.toString('ascii', 12, 16);
  if (chunk === 'VP8X') {
    return { width: 1 + bytes.readUIntLE(24, 3), height: 1 + bytes.readUIntLE(27, 3) };
  }
  if (chunk === 'VP8 ') {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === 'VP8L') {
    const bits = bytes.readUInt32LE(21);
    return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) };
  }
  return null;
}

const SIZE_READERS: Record<AcceptedImageType, (bytes: Buffer) => Size> = {
  'image/png': pngSize,
  'image/jpeg': jpegSize,
  'image/webp': webpSize,
};

/**
 * Confere a imagem gerada (#126) antes de gravá-la no Storage: no máximo
 * `MAX_GENERATED_IMAGE_BYTES`, formato aceito pela assinatura dos bytes (igual
 * ao anexo, `chat/images.ts`), o `media_type` declarado igual a ela e as
 * dimensões lidas do cabeçalho. Fora disso, `null`: a imagem não é entregue
 * (e o consumo é estornado).
 */
export function validateGeneratedImage(
  bytes: Buffer,
  declared: string | null,
): GeneratedImage | null {
  if (bytes.length === 0 || bytes.length > MAX_GENERATED_IMAGE_BYTES) return null;
  const mimeType = ACCEPTED_IMAGE_TYPES.find((type) => matchesSignature(bytes, type));
  if (mimeType === undefined || (declared !== null && declared !== mimeType)) return null;
  const size = SIZE_READERS[mimeType](bytes);
  if (!size || size.width <= 0 || size.height <= 0) return null;
  return { mimeType, ...size };
}

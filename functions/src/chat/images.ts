import { ACCEPTED_IMAGE_TYPES, MAX_IMAGE_BYTES, type AcceptedImageType } from '@ai-chat/shared';
import { imageTooLargeError, invalidImageError } from '../errors';

/** Assinatura (magic bytes) de cada formato aceito; `null` é byte livre. */
const SIGNATURES: Record<AcceptedImageType, readonly (number | null)[]> = {
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff],
  // RIFF <tamanho> WEBP
  'image/webp': [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50],
};

const DATA_URL = /^data:(image\/[a-z]+);base64,([A-Za-z0-9+/]+={0,2})$/;

function isAccepted(mimeType: string): mimeType is AcceptedImageType {
  return (ACCEPTED_IMAGE_TYPES as readonly string[]).includes(mimeType);
}

export function matchesSignature(bytes: Buffer, mimeType: AcceptedImageType): boolean {
  const signature = SIGNATURES[mimeType];
  return (
    bytes.length >= signature.length &&
    signature.every((byte, index) => byte === null || bytes[index] === byte)
  );
}

export interface ValidatedImage {
  mimeType: AcceptedImageType;
  /** Tamanho da imagem decodificada, em bytes. */
  bytes: number;
}

/**
 * Confere a imagem anexada (#83): data URL em base64, formato aceito e com a
 * assinatura do tipo declarado, e no máximo `MAX_IMAGE_BYTES`. A imagem não é
 * decodificada; quem a interpreta é o modelo.
 */
export function validateImage(dataUrl: string): ValidatedImage {
  const match = DATA_URL.exec(dataUrl);
  const mimeType = match?.[1];
  const base64 = match?.[2];
  // Base64 inteiro: múltiplo de 4, com o padding (`=`) só no fim (a regex).
  if (
    mimeType === undefined ||
    base64 === undefined ||
    !isAccepted(mimeType) ||
    base64.length % 4 !== 0
  ) {
    throw invalidImageError();
  }
  // Tamanho decodificado pela conta do base64, antes de alocar o Buffer.
  const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
  if ((base64.length / 4) * 3 - padding > MAX_IMAGE_BYTES) throw imageTooLargeError();
  const bytes = Buffer.from(base64, 'base64');
  if (!matchesSignature(bytes, mimeType)) throw invalidImageError();
  return { mimeType, bytes: bytes.length };
}

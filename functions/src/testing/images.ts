/**
 * Imagens falsas para os testes (#83): só a assinatura do formato e bytes de
 * enchimento até o tamanho pedido. Bastam para a validação da API, que não
 * decodifica a imagem.
 */
const SIGNATURES = {
  'image/png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  'image/jpeg': [0xff, 0xd8, 0xff, 0xe0],
  // RIFF <tamanho> WEBP
  'image/webp': [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50],
} as const;

function dataUrl(mimeType: keyof typeof SIGNATURES, bytes: number): string {
  const buffer = Buffer.alloc(bytes, 0x41);
  Buffer.from(SIGNATURES[mimeType]).copy(buffer);
  return `data:${mimeType};base64,${buffer.toString('base64')}`;
}

export const pngDataUrl = (bytes = 64) => dataUrl('image/png', bytes);
export const jpegDataUrl = (bytes = 64) => dataUrl('image/jpeg', bytes);
export const webpDataUrl = (bytes = 64) => dataUrl('image/webp', bytes);

/** Imagem no formato do corpo do envio. */
export function testImage(dataUrlValue = jpegDataUrl()) {
  return { dataUrl: dataUrlValue, width: 800, height: 600 };
}

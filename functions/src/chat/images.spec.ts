import { MAX_IMAGE_BYTES } from '@ai-chat/shared';
import { HttpError } from '../errors';
import { pngDataUrl, jpegDataUrl, webpDataUrl } from '../testing/images';
import { validateImage } from './images';

function failure(dataUrl: string): HttpError {
  try {
    validateImage(dataUrl);
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('não falhou');
}

describe('validateImage', () => {
  it.each([
    ['image/png', pngDataUrl()],
    ['image/jpeg', jpegDataUrl()],
    ['image/webp', webpDataUrl()],
  ])('aceita %s com a assinatura certa e devolve o tipo e os bytes', (mimeType, dataUrl) => {
    const image = validateImage(dataUrl);
    expect(image.mimeType).toBe(mimeType);
    expect(image.bytes).toBeGreaterThan(0);
  });

  it('recusa formato fora da lista (GIF) com 422 INVALID_IMAGE em pt-BR', () => {
    const gif = `data:image/gif;base64,${Buffer.from('GIF89a....').toString('base64')}`;
    const error = failure(gif);
    expect(error.status).toBe(422);
    expect(error.code).toBe('INVALID_IMAGE');
    expect(error.message).toBe('Formato de imagem não aceito. Use PNG, JPEG ou WebP.');
  });

  it('recusa tipo declarado que não bate com os bytes (PNG declarado como JPEG)', () => {
    const lying = pngDataUrl().replace('image/png', 'image/jpeg');
    expect(failure(lying).code).toBe('INVALID_IMAGE');
  });

  it('recusa data URL sem base64 válido ou vazio', () => {
    expect(failure('data:image/png;base64,').code).toBe('INVALID_IMAGE');
    expect(failure('data:image/png;base64,@@@@').code).toBe('INVALID_IMAGE');
    expect(failure('data:image/png,abc').code).toBe('INVALID_IMAGE');
  });

  it('recusa acima de MAX_IMAGE_BYTES com 413 IMAGE_TOO_LARGE em pt-BR', () => {
    const error = failure(jpegDataUrl(MAX_IMAGE_BYTES + 1));
    expect(error.status).toBe(413);
    expect(error.code).toBe('IMAGE_TOO_LARGE');
    expect(error.message).toBe('A imagem passa de 700 KB mesmo reduzida. Use uma imagem menor.');
    expect(validateImage(jpegDataUrl(MAX_IMAGE_BYTES)).bytes).toBe(MAX_IMAGE_BYTES);
  });
});

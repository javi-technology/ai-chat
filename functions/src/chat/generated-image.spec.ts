import { MAX_GENERATED_IMAGE_BYTES } from '@ai-chat/shared';
import { fakeJpeg, fakePng, fakeWebp } from '../testing/generated-images';
import { validateGeneratedImage } from './generated-image';

describe('validateGeneratedImage (#126)', () => {
  it.each([
    ['PNG', fakePng(1024, 1024), 'image/png'],
    ['JPEG', fakeJpeg(1376, 768), 'image/jpeg'],
    ['WebP', fakeWebp(800, 600), 'image/webp'],
  ])('confere a assinatura do %s e lê as dimensões', (_name, bytes, mimeType) => {
    const result = validateGeneratedImage(bytes, mimeType);
    expect(result?.mimeType).toBe(mimeType);
    expect(result && [result.width, result.height]).toEqual(
      mimeType === 'image/png'
        ? [1024, 1024]
        : mimeType === 'image/jpeg'
          ? [1376, 768]
          : [800, 600],
    );
  });

  it('sem media_type, o formato vem dos bytes', () => {
    expect(validateGeneratedImage(fakePng(), null)).toMatchObject({ mimeType: 'image/png' });
  });

  it('recusa formato declarado diferente da assinatura', () => {
    expect(validateGeneratedImage(fakePng(), 'image/jpeg')).toBeNull();
  });

  it('recusa formato fora da lista (SVG, GIF) e bytes sem assinatura', () => {
    expect(
      validateGeneratedImage(
        Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
        'image/svg+xml',
      ),
    ).toBeNull();
    expect(validateGeneratedImage(Buffer.from('GIF89a......'), null)).toBeNull();
    expect(validateGeneratedImage(Buffer.alloc(0), null)).toBeNull();
  });

  it('recusa imagem acima de 4 MB decodificados e aceita no limite', () => {
    expect(
      validateGeneratedImage(fakePng(1024, 1024, MAX_GENERATED_IMAGE_BYTES + 1), null),
    ).toBeNull();
    expect(
      validateGeneratedImage(fakePng(1024, 1024, MAX_GENERATED_IMAGE_BYTES), null),
    ).not.toBeNull();
  });

  it('recusa dimensões zeradas ou cabeçalho cortado', () => {
    expect(validateGeneratedImage(fakePng(0, 1024), null)).toBeNull();
    expect(validateGeneratedImage(fakePng().subarray(0, 20), null)).toBeNull();
    expect(validateGeneratedImage(fakeJpeg().subarray(0, 22), null)).toBeNull();
  });
});

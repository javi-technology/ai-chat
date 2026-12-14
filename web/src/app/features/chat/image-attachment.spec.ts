import { MAX_IMAGE_BYTES, MAX_IMAGE_DIMENSION, MAX_IMAGE_FILE_BYTES } from '@ai-chat/shared';
import {
  ImageEncodeError,
  type EncodedImage,
  type EncodeOptions,
  type ImageEncoder,
} from '../../core/chat/image-encoder';
import { AttachmentError, imageFileFrom, prepareImage } from './image-attachment';

function encoded(bytes: number): EncodedImage {
  return {
    dataUrl: 'data:image/jpeg;base64,/9j/',
    mimeType: 'image/jpeg',
    width: 1568,
    height: 1176,
    bytes,
  };
}

function fakeEncoder(...results: (EncodedImage | Error)[]) {
  const encode = vi.fn<(file: Blob, options: EncodeOptions) => Promise<EncodedImage>>(() => {
    const next = results.shift() ?? encoded(1000);
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return { encoder: { encode } as unknown as ImageEncoder, encode };
}

function file(type: string, size = 1000): File {
  const value = new File(['x'], 'foto', { type });
  Object.defineProperty(value, 'size', { value: size });
  return value;
}

async function failure(promise: Promise<unknown>): Promise<string> {
  const error: unknown = await promise.catch((e: unknown) => e);
  expect(error).toBeInstanceOf(AttachmentError);
  return (error as AttachmentError).message;
}

describe('prepareImage', () => {
  it.each(['image/png', 'image/jpeg', 'image/webp'])(
    'aceita %s, reduz para 1568 px e recomprime em JPEG',
    async (type) => {
      const { encoder, encode } = fakeEncoder(encoded(200_000));

      const image = await prepareImage(file(type), encoder);

      expect(image).toEqual({
        dataUrl: 'data:image/jpeg;base64,/9j/',
        width: 1568,
        height: 1176,
      });
      expect(encode).toHaveBeenCalledWith(expect.any(File), {
        maxDimension: MAX_IMAGE_DIMENSION,
        quality: 0.85,
        mimeType: 'image/jpeg',
      });
    },
  );

  it('recusa formato fora da lista com mensagem em pt-BR, sem tentar recomprimir', async () => {
    const { encoder, encode } = fakeEncoder();

    expect(await failure(prepareImage(file('image/gif'), encoder))).toBe(
      'Formato não aceito. Use PNG, JPEG ou WebP.',
    );
    expect(await failure(prepareImage(file('application/pdf'), encoder))).toBe(
      'Formato não aceito. Use PNG, JPEG ou WebP.',
    );
    expect(encode).not.toHaveBeenCalled();
  });

  it('recusa arquivo acima de 10 MB com mensagem em pt-BR', async () => {
    const { encoder, encode } = fakeEncoder();

    expect(await failure(prepareImage(file('image/png', MAX_IMAGE_FILE_BYTES + 1), encoder))).toBe(
      'A imagem passa de 10 MB. Escolha uma imagem menor.',
    );
    expect(encode).not.toHaveBeenCalled();
  });

  it('acima de 700 KB, tenta qualidades menores até caber', async () => {
    const { encoder, encode } = fakeEncoder(encoded(MAX_IMAGE_BYTES + 1), encoded(MAX_IMAGE_BYTES));

    await expect(prepareImage(file('image/png'), encoder)).resolves.toMatchObject({
      width: 1568,
    });
    expect(encode.mock.calls.map(([, options]) => options.quality)).toEqual([0.85, 0.7]);
  });

  it('se nem a menor qualidade cabe, recusa com mensagem em pt-BR', async () => {
    const big = encoded(MAX_IMAGE_BYTES + 1);
    const { encoder, encode } = fakeEncoder(big, big, big);

    expect(await failure(prepareImage(file('image/png'), encoder))).toBe(
      'A imagem passa de 700 KB mesmo reduzida. Use uma imagem menor.',
    );
    expect(encode).toHaveBeenCalledTimes(3);
  });

  it('imagem ilegível repassa a mensagem do encoder', async () => {
    const { encoder } = fakeEncoder(new ImageEncodeError());

    expect(await failure(prepareImage(file('image/png'), encoder))).toBe(
      'Não foi possível ler a imagem. Tente outro arquivo.',
    );
  });
});

describe('imageFileFrom', () => {
  function transfer(files: File[], items: { kind: string; type: string; file: File | null }[]) {
    return {
      files,
      items: items.map((item) => ({
        kind: item.kind,
        type: item.type,
        getAsFile: () => item.file,
      })),
    } as unknown as DataTransfer;
  }

  it('acha a imagem nos arquivos colados', () => {
    const image = file('image/png');
    expect(imageFileFrom(transfer([image], []))).toBe(image);
  });

  it('acha a imagem nos itens quando a lista de arquivos vem vazia (alguns navegadores)', () => {
    const image = file('image/jpeg');
    expect(imageFileFrom(transfer([], [{ kind: 'file', type: 'image/jpeg', file: image }]))).toBe(
      image,
    );
  });

  it('texto comum e arquivo que não é imagem não contam', () => {
    expect(imageFileFrom(transfer([], [{ kind: 'string', type: 'text/plain', file: null }]))).toBe(
      null,
    );
    expect(imageFileFrom(transfer([file('application/pdf')], []))).toBeNull();
    expect(imageFileFrom(null)).toBeNull();
  });

  it('formato de imagem não aceito ainda conta, para a tela explicar o motivo', () => {
    const gif = file('image/gif');
    expect(imageFileFrom(transfer([gif], []))).toBe(gif);
  });
});

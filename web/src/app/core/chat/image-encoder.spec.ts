import { TestBed } from '@angular/core/testing';
import {
  BrowserCanvasPort,
  CanvasImageEncoder,
  fitWithin,
  ImageEncodeError,
  ImageEncoder,
  type CanvasPort,
  type DecodedImage,
} from './image-encoder';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('fitWithin', () => {
  it('reduz pelo lado maior mantendo a proporção, arredondando', () => {
    expect(fitWithin(4000, 3000, 1568)).toEqual({ width: 1568, height: 1176 });
    expect(fitWithin(1000, 3001, 1568)).toEqual({ width: 522, height: 1568 });
  });

  it('não amplia imagem menor que o limite', () => {
    expect(fitWithin(800, 600, 1568)).toEqual({ width: 800, height: 600 });
  });

  it('nunca chega a zero pixel', () => {
    expect(fitWithin(10_000, 1, 100)).toEqual({ width: 100, height: 1 });
  });
});

function fakePort(overrides: Partial<CanvasPort> = {}) {
  const close = vi.fn();
  const decoded: DecodedImage = { width: 4000, height: 3000, source: {} as never, close };
  const rendered = new Blob(['x'.repeat(1234)], { type: 'image/jpeg' });
  const decode = vi.fn(() => Promise.resolve(decoded));
  const render = vi.fn(() => Promise.resolve(rendered));
  const toDataUrl = vi.fn(() => Promise.resolve('data:image/jpeg;base64,eHh4'));
  const port: CanvasPort = { decode, render, toDataUrl, ...overrides };
  return { port, close, decoded, rendered, decode, render, toDataUrl };
}

const OPTIONS = { maxDimension: 1568, quality: 0.85, mimeType: 'image/jpeg' } as const;

describe('CanvasImageEncoder', () => {
  it('decodifica, redimensiona, recomprime e devolve o data URL com as medidas', async () => {
    const { port, close, decoded, rendered, decode, render, toDataUrl } = fakePort();
    const file = new File(['png'], 'foto.png', { type: 'image/png' });

    const encoded = await new CanvasImageEncoder(port).encode(file, OPTIONS);

    expect(decode).toHaveBeenCalledWith(file);
    expect(render).toHaveBeenCalledWith(decoded.source, {
      width: 1568,
      height: 1176,
      quality: 0.85,
      mimeType: 'image/jpeg',
    });
    expect(toDataUrl).toHaveBeenCalledWith(rendered);
    expect(encoded).toEqual({
      dataUrl: 'data:image/jpeg;base64,eHh4',
      mimeType: 'image/jpeg',
      width: 1568,
      height: 1176,
      bytes: 1234,
    });
    expect(close).toHaveBeenCalledOnce();
  });

  it('imagem ilegível vira ImageEncodeError com mensagem em pt-BR', async () => {
    const { port } = fakePort({ decode: () => Promise.reject(new Error('bad')) });

    const failure: unknown = await new CanvasImageEncoder(port)
      .encode(new Blob(['?']), OPTIONS)
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(ImageEncodeError);
    expect((failure as ImageEncodeError).message).toBe(
      'Não foi possível ler a imagem. Tente outro arquivo.',
    );
  });

  it('falha ao recomprimir também vira ImageEncodeError e libera a imagem decodificada', async () => {
    const { port, close } = fakePort({ render: () => Promise.reject(new Error('canvas')) });

    await expect(new CanvasImageEncoder(port).encode(new Blob(['?']), OPTIONS)).rejects.toThrow(
      ImageEncodeError,
    );
    expect(close).toHaveBeenCalledOnce();
  });

  it('é o ImageEncoder padrão da injeção', () => {
    expect(TestBed.inject(ImageEncoder)).toBeInstanceOf(CanvasImageEncoder);
  });
});

describe('BrowserCanvasPort', () => {
  const port = new BrowserCanvasPort();

  it('decode usa createImageBitmap e expõe medidas e close', async () => {
    const bitmap = { width: 30, height: 20, close: vi.fn() };
    const create = vi.fn(() => Promise.resolve(bitmap));
    vi.stubGlobal('createImageBitmap', create);
    const blob = new Blob(['x']);

    const decoded = await port.decode(blob);

    expect(create).toHaveBeenCalledWith(blob);
    expect(decoded.width).toBe(30);
    expect(decoded.height).toBe(20);
    expect(decoded.source).toBe(bitmap);
    decoded.close();
    expect(bitmap.close).toHaveBeenCalledOnce();
  });

  it('render pinta fundo branco (transparência no JPEG) e desenha na medida pedida', async () => {
    const context = { fillStyle: '', fillRect: vi.fn(), drawImage: vi.fn() };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never);
    const out = new Blob(['y'], { type: 'image/jpeg' });
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
      this: HTMLCanvasElement,
      callback: BlobCallback,
    ) {
      expect(this.width).toBe(40);
      expect(this.height).toBe(30);
      callback(out);
    });
    const source = {} as CanvasImageSource;

    const blob = await port.render(source, {
      width: 40,
      height: 30,
      quality: 0.8,
      mimeType: 'image/jpeg',
    });

    expect(blob).toBe(out);
    expect(context.fillStyle).toBe('#ffffff');
    expect(context.fillRect).toHaveBeenCalledWith(0, 0, 40, 30);
    expect(context.drawImage).toHaveBeenCalledWith(source, 0, 0, 40, 30);
    expect(toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/jpeg', 0.8);
  });

  it('render falha sem contexto 2D ou sem blob', async () => {
    const size = { width: 1, height: 1, quality: 0.8, mimeType: 'image/jpeg' } as const;
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    await expect(port.render({} as CanvasImageSource, size)).rejects.toThrow();

    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      fillRect: vi.fn(),
      drawImage: vi.fn(),
    } as never);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) => {
      callback(null);
    });
    await expect(port.render({} as CanvasImageSource, size)).rejects.toThrow();
  });

  it('toDataUrl lê o blob como data URL', async () => {
    const url = await port.toDataUrl(new Blob(['abc'], { type: 'image/jpeg' }));
    expect(url).toBe('data:image/jpeg;base64,YWJj');
  });
});

import { contentChunk, controlledSse, sseResponse, usageChunk } from '../testing/openrouter';
import { jpegDataUrl } from '../testing/images';
import {
  clampDescription,
  IMAGE_DESCRIPTION_MAX_CHARS,
  IMAGE_DESCRIPTION_MAX_TOKENS,
  IMAGE_DESCRIPTION_TIMEOUT_MS,
  IMAGE_DESCRIPTION_PROMPT,
  openRouterImageDescriber,
} from './image-description';

/** UTF-16 bem formado: `encodeURIComponent` lança com substituto solto. */
function isWellFormed(text: string): boolean {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

/** Conversor real (#85) sobre uma OpenRouter simulada: nenhum teste chama a API. */
const MODEL = { openrouterId: 'google/gemini-2.5-flash-lite', tier: 'basic' as const };
const IMAGE = jpegDataUrl();

function describer(fetch: typeof globalThis.fetch) {
  return openRouterImageDescriber({ apiKey: () => 'sk-test', fetch });
}

describe('openRouterImageDescriber', () => {
  it('pede a descrição ao modelo de visão com a instrução, a imagem e o max_tokens decidido', async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
      bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      return Promise.resolve(
        sseResponse([
          contentChunk('Placa ', 'gen-v', 'google/gemini'),
          contentChunk('PARE.', 'gen-v', 'google/gemini'),
          ...usageChunk(0.00000012, { id: 'gen-v', model: 'google/gemini' }),
        ]),
      );
    });

    const result = await describer(fetch).describe({
      model: MODEL,
      dataUrl: IMAGE,
      signal: new AbortController().signal,
    });

    expect(result).toEqual({
      text: 'Placa PARE.',
      generationId: 'gen-v',
      servedModel: 'google/gemini',
      finishReason: 'stop',
      usage: { costNanoUsd: 120, tokensIn: 10, tokensOut: 5, reasoningTokens: null },
      failed: false,
      aborted: false,
    });
    expect(bodies[0]).toMatchObject({
      model: 'google/gemini-2.5-flash-lite',
      max_tokens: IMAGE_DESCRIPTION_MAX_TOKENS,
      provider: { zdr: true, data_collection: 'deny' },
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: IMAGE_DESCRIPTION_PROMPT },
            { type: 'image_url', image_url: { url: IMAGE } },
          ],
        },
      ],
    });
  });

  it('avisa o generationId uma vez, assim que o primeiro chunk o traz', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(
        sseResponse([
          contentChunk('Placa ', 'gen-v'),
          contentChunk('PARE.', 'gen-v'),
          ...usageChunk(0.0000001, { id: 'gen-v' }),
        ]),
      ),
    );
    const onGenerationId = vi.fn();

    await describer(fetch).describe({
      model: MODEL,
      dataUrl: IMAGE,
      signal: new AbortController().signal,
      onGenerationId,
    });

    expect(onGenerationId).toHaveBeenCalledExactlyOnceWith('gen-v');
  });

  it('erro do provedor antes do stream vira falha, sem custo suposto', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(new Response('{}', { status: 500 })),
    );

    const result = await describer(fetch).describe({
      model: MODEL,
      dataUrl: IMAGE,
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({ text: '', usage: null, failed: true, aborted: false });
  });

  it('erro no meio do stream vira falha e guarda o generationId', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(sseResponse([contentChunk('Pla', 'gen-v'), { id: 'gen-v', error: {} }])),
    );

    const result = await describer(fetch).describe({
      model: MODEL,
      dataUrl: IMAGE,
      signal: new AbortController().signal,
    });

    expect(result).toMatchObject({ generationId: 'gen-v', usage: null, failed: true });
  });

  it('abort do cliente cancela a chamada e devolve a conversão cancelada com o generationId', async () => {
    const client = new AbortController();
    let upstream: ReturnType<typeof controlledSse> | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
      upstream = controlledSse(init?.signal);
      upstream.push(contentChunk('Pla', 'gen-v'));
      setTimeout(() => {
        client.abort();
      }, 10);
      return Promise.resolve(upstream.response);
    });

    const result = await describer(fetch).describe({
      model: MODEL,
      dataUrl: IMAGE,
      signal: client.signal,
    });

    expect(result).toMatchObject({ generationId: 'gen-v', usage: null, aborted: true });
    expect(upstream?.aborted).toBe(true);
  });

  describe('prazo próprio da conversão', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('o prazo padrão é de 60 s', () => {
      expect(IMAGE_DESCRIPTION_TIMEOUT_MS).toBe(60_000);
    });

    it('resposta que não abre no prazo vira falha (não cancelamento) e aborta a chamada', async () => {
      let upstreamSignal: AbortSignal | undefined;
      const fetch = vi.fn<typeof globalThis.fetch>(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) => {
            upstreamSignal = init?.signal ?? undefined;
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      );
      const client = new AbortController();

      const pending = describer(fetch).describe({
        model: MODEL,
        dataUrl: IMAGE,
        signal: client.signal,
      });
      await vi.advanceTimersByTimeAsync(IMAGE_DESCRIPTION_TIMEOUT_MS);
      const result = await pending;

      expect(result).toMatchObject({ failed: true, aborted: false, usage: null });
      expect(upstreamSignal?.aborted).toBe(true);
      expect(client.signal.aborted).toBe(false);
    });

    it('stream que para no meio estoura o prazo: falha com o generationId recebido', async () => {
      let upstream: ReturnType<typeof controlledSse> | undefined;
      const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
        upstream = controlledSse(init?.signal);
        upstream.push(contentChunk('Pla', 'gen-v'));
        return Promise.resolve(upstream.response);
      });

      const pending = openRouterImageDescriber({
        apiKey: () => 'sk-test',
        fetch,
        timeoutMs: 5_000,
      }).describe({ model: MODEL, dataUrl: IMAGE, signal: new AbortController().signal });
      await vi.advanceTimersByTimeAsync(5_000);
      const result = await pending;

      expect(result).toMatchObject({ generationId: 'gen-v', failed: true, aborted: false });
      expect(upstream?.aborted).toBe(true);
    });

    it('conversão que termina no prazo limpa o temporizador', async () => {
      const fetch = vi.fn<typeof globalThis.fetch>(() =>
        Promise.resolve(sseResponse([contentChunk('Ok', 'gen-v'), ...usageChunk(0.0000001)])),
      );

      await describer(fetch).describe({
        model: MODEL,
        dataUrl: IMAGE,
        signal: new AbortController().signal,
      });

      expect(vi.getTimerCount()).toBe(0);
    });
  });
});

describe('clampDescription', () => {
  const MAX = IMAGE_DESCRIPTION_MAX_CHARS;

  it('emoji exatamente na fronteira sai inteiro, sem deixar substituto solto', () => {
    const result = clampDescription(`${'a'.repeat(MAX - 1)}😀`);

    expect(result).toBe('a'.repeat(MAX - 1));
    expect(isWellFormed(result)).toBe(true);
  });

  it('emoji logo antes da fronteira é preservado', () => {
    const result = clampDescription(`${'a'.repeat(MAX - 2)}😀b`);

    expect(result).toBe(`${'a'.repeat(MAX - 2)}😀`);
    expect(result).toHaveLength(MAX);
    expect(isWellFormed(result)).toBe(true);
  });

  it('texto curto só perde os espaços das pontas', () => {
    expect(clampDescription('  Placa PARE.  ')).toBe('Placa PARE.');
  });

  it('substituto solto na entrada vira o caractere de substituição', () => {
    const result = clampDescription('\uD800abc\uDC00');

    expect(result).toBe('\uFFFDabc\uFFFD');
    expect(isWellFormed(result)).toBe(true);
  });

  it('espaço que sobra no fim depois do corte sai', () => {
    expect(clampDescription(`${'a'.repeat(MAX - 1)} ${'b'.repeat(10)}`)).toBe('a'.repeat(MAX - 1));
  });

  it('nunca passa do teto em unidades UTF-16', () => {
    const result = clampDescription('😀'.repeat(MAX));

    expect(result.length).toBeLessThanOrEqual(MAX);
    expect(isWellFormed(result)).toBe(true);
  });
});

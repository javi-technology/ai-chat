import { contentChunk, controlledSse, sseResponse, usageChunk } from '../testing/openrouter';
import { jpegDataUrl } from '../testing/images';
import {
  IMAGE_DESCRIPTION_MAX_TOKENS,
  IMAGE_DESCRIPTION_PROMPT,
  openRouterImageDescriber,
} from './image-description';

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
});

import { logger } from 'firebase-functions';
import { fetchOpenRouterModels, MODELS_TIMEOUT_MS } from './models';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Item no formato de `GET /api/v1/models` (preços em USD por token, como string). */
function item(overrides: Record<string, unknown> = {}) {
  return {
    id: 'openai/gpt-4o-mini',
    name: 'OpenAI: GPT-4o-mini',
    context_length: 128_000,
    architecture: { input_modalities: ['text', 'image', 'file'], output_modalities: ['text'] },
    pricing: { prompt: '0.00000015', completion: '0.0000006', image: '0.000217' },
    ...overrides,
  };
}

function fakeFetchWith(response: Response) {
  return vi.fn<typeof fetch>().mockResolvedValue(response);
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('fetchOpenRouterModels', () => {
  it('consulta GET /api/v1/models sem chave (endpoint público) e converte os campos', async () => {
    const fakeFetch = fakeFetchWith(jsonResponse(200, { data: [item()] }));

    const result = await fetchOpenRouterModels({ fetch: fakeFetch });

    expect(result).toEqual({
      kind: 'ok',
      models: [
        {
          openrouterId: 'openai/gpt-4o-mini',
          contextTokens: 128_000,
          promptNanoUsdPerMTokens: 150_000_000,
          completionNanoUsdPerMTokens: 600_000_000,
          inputModalities: ['text', 'image', 'file'],
          outputModalities: ['text'],
          imageNanoUsdPerImage: 217_000,
        },
      ],
      invalidIds: [],
    });
    const [url, init] = fakeFetch.mock.calls[0] ?? [];
    expect(url).toBe('https://openrouter.ai/api/v1/models');
    expect(new Headers(init?.headers).get('authorization')).toBeNull();
  });

  it.each([
    ['ausente', undefined],
    ['nulo', null],
    ['zero', '0'],
  ])('omite imageNanoUsdPerImage quando pricing.image vem %s', async (_caso, image) => {
    const pricing = { prompt: '0.00000002', completion: '0.00000005', image };
    const fakeFetch = fakeFetchWith(jsonResponse(200, { data: [item({ pricing })] }));

    const result = await fetchOpenRouterModels({ fetch: fakeFetch });

    expect(result.kind === 'ok' && result.models[0]).not.toHaveProperty('imageNanoUsdPerImage');
  });

  it('lê as modalidades de saída e o preço de saída de imagem por token (#126)', async () => {
    const fakeFetch = fakeFetchWith(
      jsonResponse(200, {
        data: [
          item({
            id: 'google/gemini-3.1-flash-lite-image',
            architecture: {
              input_modalities: ['image', 'text'],
              output_modalities: ['image', 'text'],
            },
            pricing: { prompt: '0.00000025', completion: '0.0000015', image_output: '0.00003' },
          }),
        ],
      }),
    );

    const result = await fetchOpenRouterModels({ fetch: fakeFetch });

    expect(result.kind === 'ok' && result.models[0]).toEqual({
      openrouterId: 'google/gemini-3.1-flash-lite-image',
      contextTokens: 128_000,
      promptNanoUsdPerMTokens: 250_000_000,
      completionNanoUsdPerMTokens: 1_500_000_000,
      inputModalities: ['image', 'text'],
      outputModalities: ['image', 'text'],
      imageOutputNanoUsdPerMTokens: 30_000_000_000,
    });
  });

  it('omite outputModalities sem o campo e imageOutputNanoUsdPerMTokens sem preço (#126)', async () => {
    const fakeFetch = fakeFetchWith(
      jsonResponse(200, {
        data: [
          item({
            architecture: { input_modalities: ['text'] },
            pricing: { prompt: '0.0000001', completion: '0.0000002', image_output: '0' },
          }),
        ],
      }),
    );

    const result = await fetchOpenRouterModels({ fetch: fakeFetch });

    const [model] = result.kind === 'ok' ? result.models : [];
    expect(model).not.toHaveProperty('outputModalities');
    expect(model).not.toHaveProperty('imageOutputNanoUsdPerMTokens');
  });

  it.each([
    [
      'os dois',
      { image: '0', image_output: '0' },
      ['imageNanoUsdPerImage', 'imageOutputNanoUsdPerMTokens'],
    ],
    ['só a entrada', { image: '0.0', image_output: '0.00003' }, ['imageNanoUsdPerImage']],
    ['nenhum: ausente ou nulo não é zero', { image: null }, undefined],
  ])('informa à parte os preços de imagem que vieram 0: %s (#134)', async (_caso, image, zeros) => {
    const pricing = { prompt: '0.0000001', completion: '0.0000002', ...image };
    const fakeFetch = fakeFetchWith(jsonResponse(200, { data: [item({ pricing })] }));

    const result = await fetchOpenRouterModels({ fetch: fakeFetch });

    expect(result.kind === 'ok' && result.models[0]?.zeroPriceFields).toEqual(zeros);
  });

  it('trata como inválido o preço de saída de imagem negativo (#126)', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const pricing = { prompt: '0', completion: '0', image_output: '-1' };
    const fakeFetch = fakeFetchWith(jsonResponse(200, { data: [item({ pricing })] }));

    const result = await fetchOpenRouterModels({ fetch: fakeFetch });

    expect(result.kind === 'ok' && result.invalidIds).toEqual(['openai/gpt-4o-mini']);
  });

  it('ignora com aviso o item inválido isolado, sem derrubar os outros', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const fakeFetch = fakeFetchWith(
      jsonResponse(200, {
        data: [
          item({ id: 'roteador/auto', pricing: { prompt: '-1', completion: '-1' } }),
          item({ id: 'sem/contexto', context_length: null }),
          item({ id: 'sem/modalidades', architecture: {} }),
          item({ id: 'imagem/negativa', pricing: { prompt: '0', completion: '0', image: '-1' } }),
          { nada: true },
          item({ id: 'ok/modelo' }),
        ],
      }),
    );

    const result = await fetchOpenRouterModels({ fetch: fakeFetch });

    expect(result.kind === 'ok' && result.models.map((m) => m.openrouterId)).toEqual(['ok/modelo']);
    expect(warn).toHaveBeenCalledWith('openrouter.models_invalid_item', {
      openrouterId: 'roteador/auto',
    });
    expect(warn).toHaveBeenCalledWith('openrouter.models_invalid_item', { openrouterId: null });
    expect(warn).toHaveBeenCalledTimes(5);
    // O modelo curado com item inválido fica intacto, não é tratado como ausente.
    expect(result.kind === 'ok' && result.invalidIds).toEqual([
      'roteador/auto',
      'sem/contexto',
      'sem/modalidades',
      'imagem/negativa',
    ]);
  });

  it.each([
    ['HTTP 500', () => fakeFetchWith(jsonResponse(500, {})), { reason: 'http', status: 500 }],
    ['HTTP 404', () => fakeFetchWith(jsonResponse(404, {})), { reason: 'http', status: 404 }],
    [
      'falha de rede',
      () => vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')),
      { reason: 'network' },
    ],
    [
      'corpo que não é JSON',
      () => fakeFetchWith(new Response('<html>', { status: 200 })),
      { reason: 'invalid_payload' },
    ],
    [
      'envelope sem data',
      () => fakeFetchWith(jsonResponse(200, { models: [] })),
      { reason: 'invalid_payload' },
    ],
    [
      'data que não é lista',
      () => fakeFetchWith(jsonResponse(200, { data: {} })),
      { reason: 'invalid_payload' },
    ],
  ])('devolve falha com o motivo em %s', async (_caso, makeFetch, failure) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    expect(await fetchOpenRouterModels({ fetch: makeFetch() })).toEqual({
      kind: 'failed',
      ...failure,
    });
  });

  it('desiste com falha de timeout quando a consulta passa do prazo', async () => {
    vi.useFakeTimers();
    const fakeFetch = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );

    const pending = fetchOpenRouterModels({ fetch: fakeFetch });
    await vi.advanceTimersByTimeAsync(MODELS_TIMEOUT_MS);

    expect(await pending).toEqual({ kind: 'failed', reason: 'timeout' });
  });
});

import { logger } from 'firebase-functions';
import { MAX_GENERATED_IMAGE_BYTES } from '@ai-chat/shared';
import { imageGenerationBody, requestImage } from './images';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** Resposta da `/api/v1/images` no formato documentado (b64_json, usage e cabeçalhos). */
function imageResponse(overrides: Record<string, unknown> = {}) {
  return jsonResponse(
    200,
    {
      created: 1,
      data: [{ b64_json: PNG.toString('base64'), media_type: 'image/png' }],
      usage: { prompt_tokens: 12, completion_tokens: 1290, total_tokens: 1302, cost: 0.0387 },
      ...overrides,
    },
    { 'X-Generation-Id': 'gen-img-1', 'X-Provider-Name': 'Google Vertex' },
  );
}

function call(fetch: typeof globalThis.fetch, signal = new AbortController().signal) {
  return requestImage(
    imageGenerationBody({ model: 'google/gemini-3.1-flash-lite-image', prompt: 'um gato' }),
    {
      apiKey: 'sk-test',
      requestId: 'req-1',
      signal,
      fetch,
    },
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('imageGenerationBody (#126)', () => {
  it('pede uma imagem 1K quadrada em base64, com ZDR e sem coleta de dados', () => {
    expect(
      imageGenerationBody({ model: 'google/gemini-3.1-flash-lite-image', prompt: 'um gato' }),
    ).toEqual({
      model: 'google/gemini-3.1-flash-lite-image',
      prompt: 'um gato',
      n: 1,
      resolution: '1K',
      aspect_ratio: '1:1',
      response_format: 'b64_json',
      provider: { zdr: true, data_collection: 'deny' },
    });
  });
});

describe('requestImage (#126)', () => {
  it('faz POST na /api/v1/images com a chave e lê imagem, custo e geração', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValue(imageResponse());

    const result = await call(fetch);

    expect(result).toEqual({
      image: { bytes: PNG, mediaType: 'image/png' },
      generationId: 'gen-img-1',
      usage: { costNanoUsd: 38_700_000, tokensIn: 12, tokensOut: 1290, reasoningTokens: null },
    });
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://openrouter.ai/api/v1/images');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer sk-test');
    expect(JSON.parse(init?.body as string)).toMatchObject({ aspect_ratio: '1:1' });
  });

  it('sem imagem no data (bloqueio do provedor): image null, com custo e geração', async () => {
    const result = await call(vi.fn<typeof fetch>().mockResolvedValue(imageResponse({ data: [] })));
    expect(result.image).toBeNull();
    expect(result.generationId).toBe('gen-img-1');
    expect(result.usage?.costNanoUsd).toBe(38_700_000);
  });

  it.each([
    ['base64 inválido', { data: [{ b64_json: '***' }] }],
    ['b64_json ausente', { data: [{ url: 'https://x' }] }],
    ['data que não é lista', { data: 'x' }],
  ])('%s: image null', async (_name, overrides) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = await call(vi.fn<typeof fetch>().mockResolvedValue(imageResponse(overrides)));
    expect(result.image).toBeNull();
  });

  it('base64 maior que o limite da imagem gerada: sem imagem, sem decodificar', async () => {
    const big = Buffer.alloc(MAX_GENERATED_IMAGE_BYTES + 3).toString('base64');
    const decode = vi.spyOn(Buffer, 'from');

    const result = await call(
      vi.fn<typeof fetch>().mockResolvedValue(imageResponse({ data: [{ b64_json: big }] })),
    );

    expect(result.image).toBeNull();
    expect(decode).not.toHaveBeenCalledWith(big, 'base64');
    expect(result.generationId).toBe('gen-img-1');
  });

  it('base64 no limite da imagem gerada: decodifica', async () => {
    const max = Buffer.alloc(MAX_GENERATED_IMAGE_BYTES).toString('base64');

    const result = await call(
      vi.fn<typeof fetch>().mockResolvedValue(imageResponse({ data: [{ b64_json: max }] })),
    );

    expect(result.image?.bytes.length).toBe(MAX_GENERATED_IMAGE_BYTES);
  });

  it('sem media_type: mediaType null (a API confere pelos bytes)', async () => {
    const result = await call(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(imageResponse({ data: [{ b64_json: PNG.toString('base64') }] })),
    );
    expect(result.image).toEqual({ bytes: PNG, mediaType: null });
  });

  it('corpo que não é JSON: sem imagem nem custo, com a geração do cabeçalho', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const result = await call(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          new Response('<html>', { status: 200, headers: { 'X-Generation-Id': 'g' } }),
        ),
    );
    expect(result).toEqual({ image: null, generationId: 'g', usage: null });
  });

  it('402 de orçamento em voo vira SERVICE_BUSY, sem alarme de saldo (#131)', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failure: unknown = await call(
      vi.fn<typeof fetch>().mockResolvedValue(
        jsonResponse(402, {
          error: { code: 402, metadata: { limit_source: 'openrouter_in_flight_budget' } },
        }),
      ),
    ).catch((e: unknown) => e);

    expect(failure).toMatchObject({ status: 503, code: 'SERVICE_BUSY' });
    expect(warn).toHaveBeenCalledWith('openrouter.in_flight_budget', expect.anything());
    expect(error).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'CONTENT_BLOCKED'],
    [402, 'SERVICE_UNAVAILABLE'],
    [400, 'MODEL_UNAVAILABLE'],
    [502, 'MODEL_UNAVAILABLE'],
  ])('HTTP %i vira %s e loga só a lista fechada', async (status, code) => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failure: unknown = await call(
      vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          jsonResponse(status, { error: { code: status, message: 'TEXTO DO USUÁRIO' } }),
        ),
    ).catch((e: unknown) => e);
    expect(failure).toMatchObject({ code });
    expect(warn).toHaveBeenCalledWith('openrouter.upstream_error', {
      requestId: 'req-1',
      phase: 'image',
      status,
      model: 'google/gemini-3.1-flash-lite-image',
      provider: null,
      errorCode: status,
      errorType: null,
    });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('TEXTO DO USUÁRIO');
  });

  it.each([402, 403])(
    'HTTP %i por limite de gasto: SERVICE_UNAVAILABLE com log próprio (#11)',
    async (status) => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const failure: unknown = await call(
        vi.fn<typeof fetch>().mockResolvedValue(
          jsonResponse(status, {
            error: { code: status, metadata: { limit_source: 'openrouter_key_limit' } },
          }),
        ),
      ).catch((e: unknown) => e);
      expect(failure).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
      expect(error.mock.calls).toEqual([
        [
          'openrouter.spend_limit_reached',
          { requestId: 'req-1', status, limitSource: 'openrouter_key_limit' },
        ],
      ]);
    },
  );

  it('falha de rede vira 503 MODEL_UNAVAILABLE; abort é repassado', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    await expect(
      call(vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'))),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    const controller = new AbortController();
    controller.abort();
    const abort = new DOMException('aborted', 'AbortError');
    await expect(
      call(vi.fn<typeof fetch>().mockRejectedValue(abort), controller.signal),
    ).rejects.toBe(abort);
  });
});

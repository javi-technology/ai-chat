import { logger } from 'firebase-functions';
import { fetchZdrModelIds, ZDR_TIMEOUT_MS } from './zdr';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/** Endpoint no formato de `GET /api/v1/endpoints/zdr` (só os campos que importam). */
function endpoint(modelId: unknown, overrides: Record<string, unknown> = {}) {
  return {
    name: `Google | ${String(modelId)}`,
    model_id: modelId,
    model_name: 'Modelo',
    provider_name: 'Google',
    status: 0,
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

describe('fetchZdrModelIds', () => {
  it('consulta GET /api/v1/endpoints/zdr sem chave e devolve os modelos com endpoint ZDR', async () => {
    const fakeFetch = fakeFetchWith(
      jsonResponse(200, {
        data: [
          endpoint('google/gemini-3.1-flash-lite'),
          endpoint('google/gemini-3.1-flash-lite', { provider_name: 'Google Vertex' }),
          endpoint('anthropic/claude-haiku-5.5', { provider_name: 'Amazon Bedrock' }),
        ],
      }),
    );

    const result = await fetchZdrModelIds({ fetch: fakeFetch });

    expect(result).toEqual({
      kind: 'ok',
      modelIds: new Set(['google/gemini-3.1-flash-lite', 'anthropic/claude-haiku-5.5']),
    });
    const [url, init] = fakeFetch.mock.calls[0] ?? [];
    expect(url).toBe('https://openrouter.ai/api/v1/endpoints/zdr');
    expect(new Headers(init?.headers).get('authorization')).toBeNull();
  });

  it('conta o endpoint listado mesmo com status de saúde negativo (instabilidade passageira)', async () => {
    const fakeFetch = fakeFetchWith(
      jsonResponse(200, { data: [endpoint('google/gemini-3.1-flash-lite', { status: -2 })] }),
    );

    const result = await fetchZdrModelIds({ fetch: fakeFetch });

    expect(result).toEqual({ kind: 'ok', modelIds: new Set(['google/gemini-3.1-flash-lite']) });
  });

  it('ignora com aviso o endpoint sem model_id, sem derrubar os outros', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const fakeFetch = fakeFetchWith(
      jsonResponse(200, {
        data: [endpoint(''), endpoint(null), { nada: true }, endpoint('ok/modelo')],
      }),
    );

    const result = await fetchZdrModelIds({ fetch: fakeFetch });

    expect(result).toEqual({ kind: 'ok', modelIds: new Set(['ok/modelo']) });
    expect(warn).toHaveBeenCalledWith('openrouter.zdr_invalid_items', { count: 3 });
  });

  it('lista vazia é payload inválido: nunca vale como "nenhum modelo tem ZDR"', async () => {
    const result = await fetchZdrModelIds({
      fetch: fakeFetchWith(jsonResponse(200, { data: [] })),
    });

    expect(result).toEqual({ kind: 'failed', reason: 'invalid_payload' });
  });

  it('só itens inválidos também é payload inválido', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const fakeFetch = fakeFetchWith(jsonResponse(200, { data: [endpoint('')] }));

    const result = await fetchZdrModelIds({ fetch: fakeFetch });

    expect(result).toEqual({ kind: 'failed', reason: 'invalid_payload' });
  });

  it.each([
    ['sem data', { models: [] }],
    ['data não é lista', { data: {} }],
  ])('envelope inválido (%s): failed invalid_payload', async (_caso, body) => {
    const result = await fetchZdrModelIds({ fetch: fakeFetchWith(jsonResponse(200, body)) });

    expect(result).toEqual({ kind: 'failed', reason: 'invalid_payload' });
  });

  it('corpo que não é JSON: failed invalid_payload', async () => {
    const fakeFetch = fakeFetchWith(new Response('<html>', { status: 200 }));

    expect(await fetchZdrModelIds({ fetch: fakeFetch })).toEqual({
      kind: 'failed',
      reason: 'invalid_payload',
    });
  });

  it('HTTP fora de 2xx: failed http com o status', async () => {
    const fakeFetch = fakeFetchWith(jsonResponse(503, { error: 'indisponível' }));

    expect(await fetchZdrModelIds({ fetch: fakeFetch })).toEqual({
      kind: 'failed',
      reason: 'http',
      status: 503,
    });
  });

  it('erro de rede: failed network', async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

    expect(await fetchZdrModelIds({ fetch: fakeFetch })).toEqual({
      kind: 'failed',
      reason: 'network',
    });
  });

  it('estoura o prazo: aborta a consulta e devolve failed timeout', async () => {
    vi.useFakeTimers();
    const fakeFetch = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('abortado', 'AbortError'));
          });
        }),
    );

    const pending = fetchZdrModelIds({ fetch: fakeFetch });
    await vi.advanceTimersByTimeAsync(ZDR_TIMEOUT_MS);

    expect(await pending).toEqual({ kind: 'failed', reason: 'timeout' });
  });
});

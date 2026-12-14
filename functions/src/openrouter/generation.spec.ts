import { fetchGenerationCost, GENERATION_TIMEOUT_MS } from './generation';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('fetchGenerationCost', () => {
  it('consulta GET /generation com a chave e devolve custo, modelo e tokens nativos', async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse(200, {
        data: {
          id: 'gen-1',
          total_cost: 0.0000295,
          model: 'google/gemini-2.5-flash-lite',
          native_tokens_prompt: 18,
          native_tokens_completion: 70,
          finish_reason: 'stop',
        },
      }),
    );

    const result = await fetchGenerationCost('gen-1', { apiKey: 'key', fetch: fakeFetch });

    expect(result).toEqual({
      kind: 'cost',
      costNanoUsd: 29_500,
      model: 'google/gemini-2.5-flash-lite',
      tokensIn: 18,
      tokensOut: 70,
      finishReason: 'stop',
    });
    const [url, init] = fakeFetch.mock.calls[0] ?? [];
    expect(url).toBe('https://openrouter.ai/api/v1/generation?id=gen-1');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer key');
  });

  it('trata 404 como "ainda sem dado" (o custo consolida com atraso)', async () => {
    const fakeFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        jsonResponse(404, { error: { code: 404, message: 'Generation gen-1 not found' } }),
      );

    expect(await fetchGenerationCost('gen-1', { apiKey: 'k', fetch: fakeFetch })).toEqual({
      kind: 'no_data',
    });
  });

  it.each([
    ['sem total_cost', { model: 'm', native_tokens_prompt: 1, native_tokens_completion: 1 }],
    ['total_cost nulo', { total_cost: null, model: 'm' }],
    ['sem modelo', { total_cost: 0.1, native_tokens_prompt: 1, native_tokens_completion: 1 }],
  ])('devolve sem dado, nunca custo zero, quando vem %s', async (_scenario, data) => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(200, { data }));

    expect(await fetchGenerationCost('gen-1', { apiKey: 'k', fetch: fakeFetch })).toEqual({
      kind: 'no_data',
    });
  });

  it.each([429, 500, 502, 503])('trata %s como falha temporária (sem dado)', async (status) => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(status, {}));

    expect(await fetchGenerationCost('gen-1', { apiKey: 'k', fetch: fakeFetch })).toEqual({
      kind: 'no_data',
    });
  });

  it('trata falha de rede como sem dado', async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

    expect(await fetchGenerationCost('gen-1', { apiKey: 'k', fetch: fakeFetch })).toEqual({
      kind: 'no_data',
    });
  });

  describe('consulta pendurada', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    /** `fetch` que só termina quando o sinal da requisição aborta. */
    const hangingFetch = vi.fn<typeof fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('This operation was aborted', 'AbortError'));
          });
        }),
    );

    it('desiste no prazo e devolve sem dado, nunca custo zero', async () => {
      let settled = false;
      const result = fetchGenerationCost('gen-1', { apiKey: 'k', fetch: hangingFetch }).finally(
        () => {
          settled = true;
        },
      );

      await vi.advanceTimersByTimeAsync(GENERATION_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);

      expect(await result).toEqual({ kind: 'no_data' });
    });

    it('desiste no prazo também durante a leitura do corpo, como sem dado', async () => {
      // Headers 200 já chegaram; o corpo só termina quando o sinal aborta.
      const slowBodyFetch = vi.fn<typeof fetch>((_url, init) =>
        Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                reject(new DOMException('This operation was aborted', 'AbortError'));
              });
            }),
        } as Response),
      );
      const result = fetchGenerationCost('gen-1', { apiKey: 'k', fetch: slowBodyFetch });
      const settled = result.then(
        (value) => value,
        (error: unknown) => error,
      );

      await vi.advanceTimersByTimeAsync(GENERATION_TIMEOUT_MS);

      expect(await settled).toEqual({ kind: 'no_data' });
    });

    it('usa um prazo de 10 s', () => {
      expect(GENERATION_TIMEOUT_MS).toBe(10_000);
    });
  });

  it('lança com corpo 200 que não é JSON (resposta inesperada, não falha de rede)', async () => {
    const fakeFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('<html>', { status: 200 }));

    await expect(fetchGenerationCost('gen-1', { apiKey: 'k', fetch: fakeFetch })).rejects.toThrow(
      SyntaxError,
    );
  });

  it('lança em 401, que não se resolve tentando de novo', async () => {
    const fakeFetch = vi.fn<typeof fetch>().mockResolvedValue(jsonResponse(401, {}));

    await expect(fetchGenerationCost('gen-1', { apiKey: 'k', fetch: fakeFetch })).rejects.toThrow(
      '401',
    );
  });
});

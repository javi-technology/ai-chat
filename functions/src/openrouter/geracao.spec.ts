import { consultarCustoGeracao } from './geracao';

function respostaJson(status: number, corpo: unknown): Response {
  return new Response(JSON.stringify(corpo), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('consultarCustoGeracao', () => {
  it('consulta GET /generation com a chave e devolve custo, modelo e tokens nativos', async () => {
    const fetchFalso = vi.fn<typeof fetch>().mockResolvedValue(
      respostaJson(200, {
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

    const resultado = await consultarCustoGeracao('gen-1', { apiKey: 'chave', fetch: fetchFalso });

    expect(resultado).toEqual({
      tipo: 'custo',
      costNanoUsd: 29_500,
      model: 'google/gemini-2.5-flash-lite',
      tokensIn: 18,
      tokensOut: 70,
      finishReason: 'stop',
    });
    const [url, init] = fetchFalso.mock.calls[0] ?? [];
    expect(url).toBe('https://openrouter.ai/api/v1/generation?id=gen-1');
    expect(new Headers(init?.headers).get('authorization')).toBe('Bearer chave');
  });

  it('trata 404 como "ainda sem dado" (o custo consolida com atraso)', async () => {
    const fetchFalso = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        respostaJson(404, { error: { code: 404, message: 'Generation gen-1 not found' } }),
      );

    expect(await consultarCustoGeracao('gen-1', { apiKey: 'k', fetch: fetchFalso })).toEqual({
      tipo: 'sem_dado',
    });
  });

  it.each([
    ['sem total_cost', { model: 'm', native_tokens_prompt: 1, native_tokens_completion: 1 }],
    ['total_cost nulo', { total_cost: null, model: 'm' }],
    ['sem modelo', { total_cost: 0.1, native_tokens_prompt: 1, native_tokens_completion: 1 }],
  ])('devolve sem dado, nunca custo zero, quando vem %s', async (_caso, data) => {
    const fetchFalso = vi.fn<typeof fetch>().mockResolvedValue(respostaJson(200, { data }));

    expect(await consultarCustoGeracao('gen-1', { apiKey: 'k', fetch: fetchFalso })).toEqual({
      tipo: 'sem_dado',
    });
  });

  it.each([429, 500, 502, 503])('trata %s como falha temporária (sem dado)', async (status) => {
    const fetchFalso = vi.fn<typeof fetch>().mockResolvedValue(respostaJson(status, {}));

    expect(await consultarCustoGeracao('gen-1', { apiKey: 'k', fetch: fetchFalso })).toEqual({
      tipo: 'sem_dado',
    });
  });

  it('trata falha de rede como sem dado', async () => {
    const fetchFalso = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));

    expect(await consultarCustoGeracao('gen-1', { apiKey: 'k', fetch: fetchFalso })).toEqual({
      tipo: 'sem_dado',
    });
  });

  it('lança em 401, que não se resolve tentando de novo', async () => {
    const fetchFalso = vi.fn<typeof fetch>().mockResolvedValue(respostaJson(401, {}));

    await expect(
      consultarCustoGeracao('gen-1', { apiKey: 'k', fetch: fetchFalso }),
    ).rejects.toThrow('401');
  });
});

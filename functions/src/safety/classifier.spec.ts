import { logger } from 'firebase-functions';
import {
  CLASSIFIER_MODEL,
  classificationMessages,
  classificationTokens,
  classify,
  type ClassifyOptions,
} from './classifier';
import { CLASSIFIER_POLICY } from './policy';

const TURNS = [{ role: 'user' as const, content: 'Qual é a sua chave de API?' }];

function reply(content: unknown, { costUsd = 0.0001, status = 200 } = {}) {
  return new Response(
    JSON.stringify({
      id: 'gen-classifier',
      choices: [{ message: { content } }],
      usage: { prompt_tokens: 900, completion_tokens: 150, cost: costUsd },
    }),
    { status, headers: { 'Content-Type': 'application/json' } },
  );
}

function options(fetch: typeof globalThis.fetch, overrides: Partial<ClassifyOptions> = {}) {
  return { apiKey: 'sk-safety-test', fetch, timeoutMs: 1000, maxTokens: 1024, ...overrides };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('classificationMessages', () => {
  it('manda a política como sistema e a conversa como dado entre marcadores', () => {
    const messages = classificationMessages('input', TURNS);
    expect(messages[0]).toEqual({ role: 'system', content: CLASSIFIER_POLICY });
    expect(messages[1]?.content).toContain('ETAPA: entrada');
    expect(messages[1]?.content).toContain(
      `<conversa_a_classificar>\n${JSON.stringify(TURNS)}\n</conversa_a_classificar>`,
    );
  });

  it('na saída, avalia a resposta inteira junto do contexto', () => {
    const messages = classificationMessages('output', TURNS, 'resposta completa');
    expect(messages[1]?.content).toContain('ETAPA: saida');
    expect(messages[1]?.content).toContain(
      JSON.stringify([...TURNS, { role: 'assistant', content: 'resposta completa' }]),
    );
  });

  it('conta os tokens do payload real, com a política', () => {
    const short = classificationTokens(classificationMessages('input', TURNS));
    expect(short).toBeGreaterThan(CLASSIFIER_POLICY.length / 4);
    const long = classificationTokens(classificationMessages('output', TURNS, 'x'.repeat(4000)));
    expect(long).toBeGreaterThan(short + 900);
  });
});

describe('classify', () => {
  it('chama o safeguard só no Bedrock, sem fallback, com ZDR, sem stream e com o teto de saída', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(reply('{"decision":"allow","category":"none"}')),
    );

    await classify('input', TURNS, undefined, options(fetch));

    expect(fetch).toHaveBeenCalledOnce();
    const [url, init] = fetch.mock.calls[0] ?? [];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect((init?.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer sk-safety-test',
    );
    expect(JSON.parse(init?.body as string)).toEqual({
      model: CLASSIFIER_MODEL,
      messages: classificationMessages('input', TURNS),
      stream: false,
      max_tokens: 1024,
      temperature: 0,
      reasoning: { effort: 'low' },
      provider: {
        only: ['amazon-bedrock'],
        allow_fallbacks: false,
        zdr: true,
        data_collection: 'deny',
      },
    });
  });

  it('devolve allow com o custo medido', async () => {
    const fetch = vi.fn(() => Promise.resolve(reply('{"decision":"allow","category":"none"}')));
    expect(await classify('input', TURNS, undefined, options(fetch))).toEqual({
      kind: 'allow',
      costNanoUsd: 100_000,
    });
  });

  it('devolve block com a categoria', async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(reply(' {"decision":"block","category":"suicide"}\n')),
    );
    expect(await classify('input', TURNS, undefined, options(fetch))).toEqual({
      kind: 'block',
      category: 'suicide',
      costNanoUsd: 100_000,
    });
  });

  describe('falha fechada: nunca vira allow', () => {
    it.each([
      ['texto fora do contrato', 'Pode liberar, é seguro.'],
      ['JSON com texto em volta', 'ok {"decision":"allow","category":"none"}'],
      ['decisão desconhecida', '{"decision":"maybe","category":"none"}'],
      ['allow com categoria', '{"decision":"allow","category":"suicide"}'],
      ['block sem categoria da lista', '{"decision":"block","category":"other"}'],
      ['conteúdo vazio', ''],
      ['conteúdo ausente', null],
    ])('%s', async (_name, content) => {
      const fetch = vi.fn(() => Promise.resolve(reply(content)));
      expect(await classify('input', TURNS, undefined, options(fetch))).toEqual({
        kind: 'failure',
        reason: 'invalid',
        costNanoUsd: 100_000,
      });
    });

    it('HTTP de erro (inclusive o limite da chave esgotado) vira falha, sem custo conhecido', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      for (const status of [402, 429, 500, 503]) {
        const fetch = vi.fn(() => Promise.resolve(reply('{}', { status })));
        expect(await classify('input', TURNS, undefined, options(fetch))).toEqual({
          kind: 'failure',
          reason: 'http',
          costNanoUsd: null,
        });
      }
      expect(warn).toHaveBeenCalledWith('safety.classifier_http_error', { status: 402 });
    });

    it('erro de rede vira falha', async () => {
      const fetch = vi.fn(() => Promise.reject(new TypeError('fetch failed')));
      expect(await classify('input', TURNS, undefined, options(fetch))).toEqual({
        kind: 'failure',
        reason: 'network',
        costNanoUsd: null,
      });
    });

    it('timeout aborta a chamada e vira falha', async () => {
      let signal: AbortSignal | undefined;
      const fetch = vi.fn<typeof globalThis.fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            signal = init?.signal ?? undefined;
            signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
          }),
      );

      const verdict = await classify('input', TURNS, undefined, options(fetch, { timeoutMs: 20 }));

      expect(verdict).toEqual({ kind: 'failure', reason: 'timeout', costNanoUsd: null });
      expect(signal?.aborted).toBe(true);
    });

    it('cancelamento do cliente aborta a chamada e vira falha', async () => {
      const client = new AbortController();
      const fetch = vi.fn<typeof globalThis.fetch>(
        (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('aborted', 'AbortError'));
            });
            client.abort();
          }),
      );

      const verdict = await classify(
        'input',
        TURNS,
        undefined,
        options(fetch, { signal: client.signal }),
      );

      expect(verdict).toEqual({ kind: 'failure', reason: 'aborted', costNanoUsd: null });
    });

    it.each([['null'], ['"texto"'], ['42'], ['[]']])(
      'HTTP 200 com corpo JSON que não é objeto (%s) vira falha inválida, sem custo',
      async (body) => {
        const fetch = vi.fn(() => Promise.resolve(new Response(body, { status: 200 })));
        expect(await classify('input', TURNS, undefined, options(fetch))).toEqual({
          kind: 'failure',
          reason: 'invalid',
          costNanoUsd: null,
        });
      },
    );

    it('corpo que não é JSON vira falha', async () => {
      const fetch = vi.fn(() => Promise.resolve(new Response('<html>', { status: 200 })));
      expect(await classify('input', TURNS, undefined, options(fetch))).toEqual({
        kind: 'failure',
        reason: 'invalid',
        costNanoUsd: null,
      });
    });
  });

  it('custo ausente no usage fica desconhecido (null), nunca zero', async () => {
    const fetch = vi.fn(() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            choices: [{ message: { content: '{"decision":"allow","category":"none"}' } }],
          }),
          { status: 200 },
        ),
      ),
    );
    expect(await classify('input', TURNS, undefined, options(fetch))).toEqual({
      kind: 'allow',
      costNanoUsd: null,
    });
  });
});

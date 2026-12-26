import { logger } from 'firebase-functions';
import { HttpError } from '../errors';
import { chatCompletionBody, openChatStream, readChatStream, type ChatChunk } from './chat';
import { sseBody, sseResponse } from '../testing/openrouter';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('chatCompletionBody', () => {
  it('pede stream com max_tokens do plano, ZDR e sem coleta de dados (bloco 4)', () => {
    const body = chatCompletionBody({
      model: 'meta-llama/llama-3.1-8b-instruct',
      tier: 'basic',
      maxTokens: 512,
      messages: [{ role: 'user', content: 'oi' }],
    });
    expect(body).toEqual({
      model: 'meta-llama/llama-3.1-8b-instruct',
      messages: [{ role: 'user', content: 'oi' }],
      stream: true,
      max_tokens: 512,
      provider: { zdr: true, data_collection: 'deny' },
      reasoning: { enabled: false },
    });
  });

  it('leva as alternativas em models, depois do modelo pedido (#131)', () => {
    const input = { model: 'm', tier: 'basic' as const, maxTokens: 10, messages: [] };
    expect(chatCompletionBody({ ...input, fallbacks: ['a', 'b'] })).toMatchObject({
      model: 'm',
      models: ['a', 'b'],
      provider: { zdr: true, data_collection: 'deny' },
    });
    expect(chatCompletionBody({ ...input, fallbacks: [] })).not.toHaveProperty('models');
  });

  it('mensagem com imagem vira content multimodal (texto + image_url) da OpenRouter (#83)', () => {
    const image = 'data:image/jpeg;base64,/9j/4AAQ';
    const body = chatCompletionBody({
      model: 'm',
      tier: 'basic',
      maxTokens: 10,
      messages: [
        { role: 'system', content: 'política' },
        { role: 'user', content: 'o que tem na foto?', images: [image] },
      ],
    });
    expect(body.messages).toEqual([
      { role: 'system', content: 'política' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'o que tem na foto?' },
          { type: 'image_url', image_url: { url: image } },
        ],
      },
    ]);
  });

  it('sem texto, a mensagem com imagem leva só a parte image_url', () => {
    const image = 'data:image/png;base64,iVBORw0KGgo=';
    const body = chatCompletionBody({
      model: 'm',
      tier: 'basic',
      maxTokens: 10,
      messages: [{ role: 'user', content: '', images: [image] }],
    });
    expect(body.messages).toEqual([
      { role: 'user', content: [{ type: 'image_url', image_url: { url: image } }] },
    ]);
  });

  it('lista de imagens vazia mantém o content em texto simples', () => {
    const body = chatCompletionBody({
      model: 'm',
      tier: 'basic',
      maxTokens: 10,
      messages: [{ role: 'user', content: 'oi', images: [] }],
    });
    expect(body.messages).toEqual([{ role: 'user', content: 'oi' }]);
  });

  it.each(['basic', 'standard'] as const)(
    'desliga o raciocínio na faixa %s (bloco 1), sem usar exclude',
    (tier) => {
      const body = chatCompletionBody({ model: 'm', tier, maxTokens: 10, messages: [] });
      expect(body.reasoning).toEqual({ enabled: false });
    },
  );

  it.each(['advanced', 'premium'] as const)(
    'não envia reasoning na faixa %s: vale o padrão do modelo',
    (tier) => {
      const body = chatCompletionBody({ model: 'm', tier, maxTokens: 10, messages: [] });
      expect(body).not.toHaveProperty('reasoning');
    },
  );

  it('nas faixas caras prefere os provedores que cancelam no abort', () => {
    const body = chatCompletionBody({
      model: 'x-ai/grok-4',
      tier: 'premium',
      maxTokens: 4096,
      messages: [],
    });
    expect(body.provider).toEqual({
      zdr: true,
      data_collection: 'deny',
      order: ['openai', 'anthropic', 'deepinfra', 'deepseek', 'xai', 'together'],
      allow_fallbacks: true,
    });
  });
});

describe('openChatStream', () => {
  const body = chatCompletionBody({ model: 'm', tier: 'basic', maxTokens: 10, messages: [] });

  async function failWith(response: Response) {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failure: unknown = await openChatStream(body, {
      apiKey: 'k',
      requestId: 'req-1',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(response),
      signal: new AbortController().signal,
    }).catch((e: unknown) => e);
    return { failure, logged: warn.mock.calls };
  }

  const NO_DETAIL = { provider: null, errorCode: null, errorType: null };

  it.each([402, 403, 429])(
    'loga o motivo do %i numa lista fechada de campos (#104)',
    async (status) => {
      const { logged } = await failWith(
        new Response(
          JSON.stringify({
            error: {
              code: status,
              message: 'TEXTO',
              metadata: {
                error_type: 'rate_limit_exceeded',
                provider_name: 'Amazon Bedrock',
                raw: 'TEXTO',
                flagged_input: 'TEXTO',
              },
            },
            user_id: 'user_x',
          }),
          { status },
        ),
      );
      expect(logged).toEqual([
        [
          'openrouter.upstream_error',
          {
            requestId: 'req-1',
            phase: 'open',
            status,
            model: 'm',
            provider: 'Amazon Bedrock',
            errorCode: status,
            errorType: 'rate_limit_exceeded',
          },
        ],
      ]);
    },
  );

  it.each([
    ['não é JSON', '<html>erro</html>'],
    ['é null', 'null'],
    ['não traz error', '{}'],
    [
      'passa do teto de leitura',
      JSON.stringify({ error: { code: 400, message: 'x'.repeat(70_000) } }),
    ],
  ])('corpo de erro que %s: loga só o status, sem falhar', async (_name, text) => {
    const { failure, logged } = await failWith(new Response(text, { status: 400 }));
    expect(failure).toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(logged).toEqual([
      [
        'openrouter.upstream_error',
        { requestId: 'req-1', phase: 'open', status: 400, model: 'm', ...NO_DETAIL },
      ],
    ]);
  });

  // Bem formados, mas desconhecidos: formato não prova que o valor é seguro.
  it.each([400, 503])(
    'HTTP %i com valores desconhecidos bem formados: loga só "other"',
    async (status) => {
      const { logged } = await failWith(
        new Response(
          JSON.stringify({
            error: {
              code: 'cpf_12345678900',
              metadata: { error_type: 'paciente_maria_souza', provider_name: 'Maria Souza' },
            },
          }),
          { status },
        ),
      );
      expect(logged).toEqual([
        [
          'openrouter.upstream_error',
          {
            requestId: 'req-1',
            phase: 'open',
            status,
            model: 'm',
            provider: 'other',
            errorCode: 'other',
            errorType: 'other',
          },
        ],
      ]);
    },
  );

  it('corpo de erro que nunca termina: desiste em 1 s e cancela a leitura', async () => {
    vi.useFakeTimers();
    try {
      const cancel = vi.fn();
      const pending = failWith(new Response(new ReadableStream({ cancel }), { status: 503 }));
      await vi.advanceTimersByTimeAsync(1000);
      const { failure } = await pending;
      expect(failure).toMatchObject({ code: 'MODEL_UNAVAILABLE' });
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('faz POST no chat/completions com a chave e devolve o corpo do stream', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(sseResponse(['[DONE]']));
    const signal = new AbortController().signal;

    const stream = await openChatStream(body, {
      apiKey: 'sk-test',
      requestId: 'req-1',
      fetch: fetchFn,
      signal,
    });

    expect(stream).toBeInstanceOf(ReadableStream);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(signal);
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sk-test');
    expect(JSON.parse(init?.body as string)).toEqual(body);
  });

  it('402 de orçamento em voo é passageiro: SERVICE_BUSY e log próprio (#131)', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failure: unknown = await openChatStream(body, {
      apiKey: 'k',
      requestId: 'req-1',
      fetch: vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: {
              code: 402,
              message: 'TEXTO',
              metadata: { limit_source: 'openrouter_in_flight_budget', remedy_hint: 'TEXTO' },
            },
          }),
          { status: 402 },
        ),
      ),
      signal: new AbortController().signal,
    }).catch((e: unknown) => e);

    expect(failure).toMatchObject({ status: 503, code: 'SERVICE_BUSY' });
    expect(warn).toHaveBeenCalledWith('openrouter.in_flight_budget', {
      requestId: 'req-1',
      status: 402,
    });
    expect(error).not.toHaveBeenCalled();
    expect(JSON.stringify(warn.mock.calls)).not.toContain('TEXTO');
  });

  it.each(['openrouter_credits', 'valor-novo', undefined])(
    '402 com limit_source %s segue como falta de crédito',
    async (limitSource) => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const failure: unknown = await openChatStream(body, {
        apiKey: 'k',
        requestId: 'req-1',
        fetch: vi
          .fn<typeof fetch>()
          .mockResolvedValue(
            new Response(
              JSON.stringify({ error: { code: 402, metadata: { limit_source: limitSource } } }),
              { status: 402 },
            ),
          ),
        signal: new AbortController().signal,
      }).catch((e: unknown) => e);

      expect(failure).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect(error).toHaveBeenCalledWith('openrouter.out_of_credits');
    },
  );

  it.each([
    [403, 422, 'CONTENT_BLOCKED'],
    [402, 503, 'SERVICE_UNAVAILABLE'],
    [429, 503, 'MODEL_UNAVAILABLE'],
    [404, 503, 'MODEL_UNAVAILABLE'],
    [500, 503, 'MODEL_UNAVAILABLE'],
  ])('mapeia o %i da OpenRouter para %i %s, sem expor detalhe', async (upstream, status, code) => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const fetchFn = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('{"error":{"message":"x"}}', { status: upstream }));

    const failure: unknown = await openChatStream(body, {
      apiKey: 'k',
      requestId: 'req-1',
      fetch: fetchFn,
      signal: new AbortController().signal,
    }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(HttpError);
    expect(failure).toMatchObject({ status, code });
  });

  describe('limite de gasto da OpenRouter (#11)', () => {
    /** Corpo no formato da doc de limites; a mensagem traz valores que não podem ir ao log. */
    function limitBody(status: number, limitSource?: unknown) {
      return JSON.stringify({
        error: {
          code: status,
          message: 'Limit exceeded. $52.00 of $50.00 used',
          metadata: {
            ...(limitSource === undefined ? {} : { limit_source: limitSource }),
            remedy_hint: 'TEXTO',
            limit_usd: 50,
            spend_usd: 52,
          },
        },
      });
    }

    async function refuse(status: number, body: string) {
      const error = vi.spyOn(logger, 'error');
      const { failure, logged } = await failWith(new Response(body, { status }));
      return { failure, logged, errors: error.mock.calls };
    }

    it.each(
      [402, 403].flatMap((status) =>
        ['openrouter_key_limit', 'openrouter_workspace_budget', 'openrouter_guardrail_budget'].map(
          (source) => [status, source] as const,
        ),
      ),
    )('%i com %s: SERVICE_UNAVAILABLE e log próprio, sem os valores', async (status, source) => {
      const { failure, logged, errors } = await refuse(status, limitBody(status, source));

      expect(failure).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
      expect(errors).toEqual([
        ['openrouter.spend_limit_reached', { requestId: 'req-1', status, limitSource: source }],
      ]);
      const text = JSON.stringify([logged, errors]);
      for (const leaked of ['TEXTO', '52', '$50']) expect(text).not.toContain(leaked);
    });

    it.each([
      ['sem limit_source', limitBody(403)],
      ['com limit_source desconhecido', limitBody(403, 'maria_souza')],
      ['com corpo ilegível', '<html>erro</html>'],
      [
        'de moderação',
        JSON.stringify({
          error: {
            code: 403,
            message: 'flagged',
            metadata: { error_type: 'content_policy_violation', reasons: ['x'] },
          },
        }),
      ],
    ])('403 %s: segue CONTENT_BLOCKED, sem log de limite', async (_name, body) => {
      const { failure, logged, errors } = await refuse(403, body);

      expect(failure).toMatchObject({ status: 422, code: 'CONTENT_BLOCKED' });
      expect(errors).toEqual([]);
      expect(JSON.stringify(logged)).not.toContain('maria_souza');
    });

    it.each([
      ['de saldo da conta', limitBody(402, 'openrouter_credits')],
      ['sem limit_source', limitBody(402)],
      ['com corpo ilegível', '<html>erro</html>'],
    ])('402 %s: segue como falta de crédito', async (_name, body) => {
      const { failure, errors } = await refuse(402, body);

      expect(failure).toMatchObject({ status: 503, code: 'SERVICE_UNAVAILABLE' });
      expect(errors).toEqual([['openrouter.out_of_credits']]);
    });

    it('limit_source em outro status não muda o erro', async () => {
      const { failure, errors } = await refuse(429, limitBody(429, 'openrouter_key_limit'));

      expect(failure).toMatchObject({ code: 'MODEL_UNAVAILABLE' });
      expect(errors).toEqual([]);
    });
  });

  it('falha de rede vira 503 MODEL_UNAVAILABLE e loga a causa', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(
      new TypeError('fetch failed', {
        cause: Object.assign(new Error('x'), { code: 'ECONNRESET' }),
      }),
    );
    await expect(
      openChatStream(body, {
        apiKey: 'k',
        requestId: 'req-1',
        fetch: fetchFn,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
    expect(warn).toHaveBeenCalledWith('openrouter.network_error', {
      requestId: 'req-1',
      model: 'm',
      errorName: 'TypeError',
      errorCode: 'ECONNRESET',
    });
  });
});

async function collect(stream: ReadableStream<Uint8Array>): Promise<ChatChunk[]> {
  const chunks: ChatChunk[] = [];
  for await (const chunk of readChatStream(stream)) chunks.push(chunk);
  return chunks;
}

describe('readChatStream', () => {
  it('lê id, modelo servido, deltas, finish_reason e usage do último chunk', async () => {
    const chunks = await collect(
      sseBody([
        { id: 'gen-1', model: 'meta/llama', choices: [{ delta: { content: 'Ol' } }] },
        { id: 'gen-1', model: 'meta/llama', choices: [{ delta: { content: 'á' } }] },
        {
          id: 'gen-1',
          model: 'meta/llama',
          choices: [{ delta: { content: '' }, finish_reason: 'stop' }],
        },
        {
          id: 'gen-1',
          model: 'meta/llama',
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 3, cost: 0.00000055 },
        },
        '[DONE]',
      ]),
    );

    expect(chunks.map((c) => c.text).join('')).toBe('Olá');
    expect(chunks[0]).toMatchObject({ generationId: 'gen-1', model: 'meta/llama' });
    expect(chunks.find((c) => c.finishReason)?.finishReason).toBe('stop');
    expect(chunks.at(-1)?.usage).toEqual({
      costNanoUsd: 550,
      tokensIn: 12,
      tokensOut: 3,
      reasoningTokens: null,
    });
  });

  it('lê os tokens de raciocínio de completion_tokens_details', async () => {
    const chunks = await collect(
      sseBody([
        {
          id: 'g',
          model: 'm',
          choices: [],
          usage: {
            prompt_tokens: 5,
            completion_tokens: 40,
            completion_tokens_details: { reasoning_tokens: 32 },
            cost: 0.000001,
          },
        },
        '[DONE]',
      ]),
    );
    expect(chunks[0]?.usage?.reasoningTokens).toBe(32);
  });

  it('reasoning_tokens zero é zero; ausente ou inválido fica sem dado (null)', async () => {
    const usage = (details: unknown) => ({
      id: 'g',
      model: 'm',
      choices: [],
      usage: { completion_tokens_details: details, cost: 0.000001 },
    });
    const chunks = await collect(
      sseBody([usage({ reasoning_tokens: 0 }), usage({}), usage({ reasoning_tokens: '3' })]),
    );
    expect(chunks.map((c) => c.usage?.reasoningTokens)).toEqual([0, null, null]);
  });

  it('ignora comentários de keep-alive e o raciocínio (não é texto entregue)', async () => {
    const chunks = await collect(
      sseBody([
        ': OPENROUTER PROCESSING',
        { id: 'g', model: 'm', choices: [{ delta: { content: null, reasoning: 'pensando' } }] },
        '[DONE]',
      ]),
    );
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe('');
  });

  it('leva código, tipo e provedor do erro no meio do stream, sem a mensagem', async () => {
    const chunks = await collect(
      sseBody([
        { id: 'g', model: 'm', choices: [{ delta: { content: 'a' } }] },
        {
          id: 'g',
          model: 'm',
          provider: 'Google',
          error: {
            code: 502,
            message: 'provider down',
            metadata: { error_type: 'provider_unavailable' },
          },
          choices: [{ delta: { content: '' }, finish_reason: 'error' }],
        },
      ]),
    );
    expect(chunks.at(-1)).toMatchObject({
      error: { errorCode: 502, errorType: 'provider_unavailable', provider: 'Google' },
      finishReason: 'error',
    });
    expect(chunks[0]?.error).toBeNull();
  });

  it('valores desconhecidos no erro do stream viram "other"', async () => {
    const chunks = await collect(
      sseBody([
        {
          provider: 'Maria Souza',
          error: { code: 5511999990000, metadata: { error_type: 'paciente_maria_souza' } },
        },
      ]),
    );
    expect(chunks[0]?.error).toEqual({
      provider: 'other',
      errorCode: 'other',
      errorType: 'other',
      limitSource: null,
    });
  });

  it('usage sem custo válido fica sem dado (null), nunca zero', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const chunks = await collect(
      sseBody([
        { id: 'g', model: 'm', choices: [], usage: { prompt_tokens: 1, completion_tokens: 1 } },
        '[DONE]',
      ]),
    );
    expect(chunks[0]?.usage).toBeNull();
  });

  it('ignora linha que não é JSON com aviso', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const chunks = await collect(sseBody(['{quebrado', '[DONE]']));
    expect(chunks).toEqual([]);
    expect(warn).toHaveBeenCalledWith('openrouter.invalid_chunk');
  });
});

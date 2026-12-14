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

  it('faz POST no chat/completions com a chave e devolve o corpo do stream', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(sseResponse(['[DONE]']));
    const signal = new AbortController().signal;

    const stream = await openChatStream(body, { apiKey: 'sk-test', fetch: fetchFn, signal });

    expect(stream).toBeInstanceOf(ReadableStream);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(signal);
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer sk-test');
    expect(JSON.parse(init?.body as string)).toEqual(body);
  });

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
      fetch: fetchFn,
      signal: new AbortController().signal,
    }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(HttpError);
    expect(failure).toMatchObject({ status, code });
  });

  it('falha de rede vira 503 MODEL_UNAVAILABLE', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(
      openChatStream(body, { apiKey: 'k', fetch: fetchFn, signal: new AbortController().signal }),
    ).rejects.toMatchObject({ code: 'MODEL_UNAVAILABLE' });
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

  it('marca erro no meio do stream', async () => {
    const chunks = await collect(
      sseBody([
        { id: 'g', model: 'm', choices: [{ delta: { content: 'a' } }] },
        {
          id: 'g',
          model: 'm',
          error: { code: 502, message: 'provider down' },
          choices: [{ delta: { content: '' }, finish_reason: 'error' }],
        },
      ]),
    );
    expect(chunks.at(-1)).toMatchObject({ error: true, finishReason: 'error' });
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

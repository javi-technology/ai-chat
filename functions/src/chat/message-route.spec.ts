import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { MAX_MESSAGE_CHARS, streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { readWallet } from '../billing/credits';
import { GENERATOR_POLICY } from '../safety/policy';
import {
  BROWSER_UA,
  chatApp,
  chatUser,
  seedChat,
  TEST_PLAN,
  testModel,
  userCostUsd,
} from '../testing/chat';
import { testDb } from '../testing/firestore';
import {
  contentChunk,
  controlledSse,
  sseResponse,
  usageChunk,
  type SseItem,
} from '../testing/openrouter';

const db = testDb();
const NOW = new Date('2026-12-03T15:00:00Z');

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

function codeOf(response: request.Response): unknown {
  return (response.body as { code?: unknown }).code;
}

/** OpenRouter simulada que responde sempre o mesmo stream e guarda os corpos. */
function fakeOpenRouter(items: readonly SseItem[]) {
  const bodies: Record<string, unknown>[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
    bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
    return Promise.resolve(sseResponse(items));
  });
  return { fetch, bodies };
}

async function setup(options: { plan?: object; model?: object } = {}) {
  const modelId = await seedChat(db, options);
  const user = await chatUser(db);
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  return { modelId, ...user, conversationId: conversation.id };
}

function send(
  app: Parameters<typeof request>[0],
  { auth, conversationId, modelId }: { auth: string; conversationId: string; modelId: string },
  content = 'Olá',
  requestId: string = randomUUID(),
) {
  return request(app)
    .post(`/conversations/${conversationId}/messages`)
    .set('Authorization', auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId, modelId, content });
}

async function messages(conversationId: string) {
  const snapshot = await db
    .collection(`conversations/${conversationId}/messages`)
    .orderBy('position')
    .get();
  return snapshot.docs.map((doc) => doc.data());
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /conversations/:id/messages', () => {
  it('reserva, transmite a resposta em SSE, grava as mensagens e acerta pelo usage', async () => {
    const ctx = await setup();
    // 150 nUSD = 150 micropontos com o fator 1000.
    const openRouter = fakeOpenRouter([
      contentChunk('Oi, '),
      contentChunk('tudo bem?'),
      ...usageChunk(userCostUsd(150)),
    ]);
    const requestId = randomUUID();

    const response = await send(
      chatApp(db, { fetch: openRouter.fetch, now: () => NOW }),
      ctx,
      'Olá',
      requestId,
    );

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['cache-control']).toBe('no-cache');
    const events = parseEvents(response.text);
    expect(events[0]).toMatchObject({ type: 'start', conversationId: ctx.conversationId });
    expect(
      events
        .filter((e) => e.type === 'delta')
        .map((e) => e.text)
        .join(''),
    ).toBe('Oi, tudo bem?');
    expect(events.at(-1)).toEqual({ type: 'done', emptyResponse: false });

    expect(await messages(ctx.conversationId)).toEqual([
      expect.objectContaining({ role: 'user', content: 'Olá', status: 'complete', position: 0 }),
      expect.objectContaining({
        role: 'assistant',
        content: 'Oi, tudo bem?',
        status: 'complete',
        position: 1,
        requestId,
        modelId: ctx.modelId,
        servedModel: 'served/model',
      }),
    ]);
    const reservation = await db.doc(`reservations/${ctx.uid}_${requestId}`).get();
    expect(reservation.get('status')).toBe('settled');
    expect(await readWallet(db, ctx.uid)).toMatchObject({
      franchiseMicropoints: 1_000_000 - 150,
      topupMicropoints: 0,
      heldMicropoints: 0,
    });
    const usage = await db.doc(`users/${ctx.uid}/ledger/${requestId}_usage`).get();
    expect(usage.get('model')).toBe('served/model');
  });

  it('chama a OpenRouter com a política no sistema, o histórico, o slug, o max_tokens do plano e ZDR', async () => {
    const ctx = await setup();
    const first = fakeOpenRouter([contentChunk('Resposta 1'), ...usageChunk(0.0000001)]);
    await send(chatApp(db, { fetch: first.fetch }), ctx, 'Pergunta 1');
    const second = fakeOpenRouter([contentChunk('Resposta 2'), ...usageChunk(0.0000001)]);

    await send(chatApp(db, { fetch: second.fetch }), ctx, 'Pergunta 2');

    expect(second.bodies[0]).toEqual({
      model: 'vendor/basic-model',
      messages: [
        { role: 'system', content: GENERATOR_POLICY },
        { role: 'user', content: 'Pergunta 1' },
        { role: 'assistant', content: 'Resposta 1' },
        { role: 'user', content: 'Pergunta 2' },
      ],
      stream: true,
      max_tokens: TEST_PLAN.maxTokens,
      provider: { zdr: true, data_collection: 'deny' },
      reasoning: { enabled: false },
    });
  });

  /** `reasoningTokens` `null`: o usage vem sem `completion_tokens_details`. */
  function reasoningUsage(reasoningTokens: number | null) {
    return [
      contentChunk('Oi'),
      {
        id: 'gen-test',
        model: 'served/model',
        choices: [],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 20,
          ...(reasoningTokens === null
            ? {}
            : { completion_tokens_details: { reasoning_tokens: reasoningTokens } }),
          cost: userCostUsd(300),
        },
      },
      '[DONE]',
    ];
  }

  it('raciocínio em basic: avisa, grava os tokens e cobra o consumo real', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const ctx = await setup();
    const requestId = randomUUID();

    await send(
      chatApp(db, { fetch: fakeOpenRouter(reasoningUsage(15)).fetch }),
      ctx,
      'Olá',
      requestId,
    );

    expect(warn).toHaveBeenCalledWith('openrouter.reasoning_in_low_tier', {
      requestId,
      model: 'vendor/basic-model',
      servedModel: 'served/model',
      tier: 'basic',
      reasoningTokens: 15,
    });
    const usage = await db.doc(`users/${ctx.uid}/ledger/${requestId}_usage`).get();
    expect(usage.get('reasoningTokens')).toBe(15);
    expect((await readWallet(db, ctx.uid)).franchiseMicropoints).toBe(1_000_000 - 300);
  });

  const ALL_TIERS = ['basic', 'standard', 'advanced', 'premium'] as const;

  /** Envia pela rota com um modelo da faixa e devolve o aviso e o ledger. */
  async function sendInTier(tier: (typeof ALL_TIERS)[number], reasoningTokens: number | null) {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const ctx = await setup({ model: testModel({ tier }) });
    const requestId = randomUUID();
    const response = await send(
      chatApp(db, { fetch: fakeOpenRouter(reasoningUsage(reasoningTokens)).fetch }),
      ctx,
      'Olá',
      requestId,
    );
    expect(response.status).toBe(200);
    const warned = warn.mock.calls.filter(
      ([event]) => event === 'openrouter.reasoning_in_low_tier',
    );
    const usage = await db.doc(`users/${ctx.uid}/ledger/${requestId}_usage`).get();
    return { warned, requestId, usage };
  }

  it.each(['basic', 'standard'] as const)(
    'raciocínio em %s pela rota: registra o aviso com modelo e faixa',
    async (tier) => {
      const { warned, requestId, usage } = await sendInTier(tier, 15);

      expect(warned).toEqual([
        [
          'openrouter.reasoning_in_low_tier',
          {
            requestId,
            model: 'vendor/basic-model',
            servedModel: 'served/model',
            tier,
            reasoningTokens: 15,
          },
        ],
      ]);
      expect(usage.get('reasoningTokens')).toBe(15);
    },
  );

  it.each(['advanced', 'premium'] as const)(
    'raciocínio em %s pela rota é permitido: sem aviso',
    async (tier) => {
      const { warned, usage } = await sendInTier(tier, 15);

      expect(warned).toEqual([]);
      expect(usage.get('reasoningTokens')).toBe(15);
    },
  );

  it.each(ALL_TIERS)(
    'reasoning_tokens ausente em %s: sem aviso e ledger com null, nunca 0',
    async (tier) => {
      const { warned, usage } = await sendInTier(tier, null);

      expect(warned).toEqual([]);
      expect(usage.exists).toBe(true);
      expect(usage.get('reasoningTokens')).toBeNull();
    },
  );

  it('raciocínio em basic com usage sem custo: avisa e deixa pending_cost, sem débito', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const ctx = await setup();
    const requestId = randomUUID();
    const openRouter = fakeOpenRouter([
      contentChunk('Oi'),
      {
        id: 'gen-test',
        model: 'served/model',
        choices: [],
        usage: {
          prompt_tokens: 10,
          completion_tokens: 20,
          completion_tokens_details: { reasoning_tokens: 15 },
        },
      },
      '[DONE]',
    ]);

    await send(chatApp(db, { fetch: openRouter.fetch }), ctx, 'Olá', requestId);

    expect(warn).toHaveBeenCalledWith('openrouter.usage_without_cost');
    expect(warn).toHaveBeenCalledWith('openrouter.reasoning_in_low_tier', {
      requestId,
      model: 'vendor/basic-model',
      servedModel: 'served/model',
      tier: 'basic',
      reasoningTokens: 15,
    });
    const reservation = await db.doc(`reservations/${ctx.uid}_${requestId}`).get();
    expect(reservation.get('status')).toBe('pending_cost');
    expect((await db.doc(`users/${ctx.uid}/ledger/${requestId}_usage`).get()).exists).toBe(false);
    expect((await readWallet(db, ctx.uid)).franchiseMicropoints).toBe(1_000_000);
  });

  it('sem tokens de raciocínio em basic: sem aviso', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const ctx = await setup();

    await send(chatApp(db, { fetch: fakeOpenRouter(reasoningUsage(0)).fetch }), ctx);

    expect(warn).not.toHaveBeenCalledWith('openrouter.reasoning_in_low_tier', expect.anything());
  });

  it('resposta vazia por raciocínio: estorna o consumo e avisa no done', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter([
      { id: 'gen-test', model: 'm', choices: [{ delta: { content: null, reasoning: '...' } }] },
      ...usageChunk(0.0000002, { finishReason: 'length' }),
    ]);

    const response = await send(chatApp(db, { fetch: openRouter.fetch }), ctx);

    expect(parseEvents(response.text).at(-1)).toEqual({ type: 'done', emptyResponse: true });
    expect((await readWallet(db, ctx.uid)).franchiseMicropoints).toBe(1_000_000);
  });

  it('sem usage no fim, deixa a reserva pending_cost para a reconciliação', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const ctx = await setup();
    const openRouter = fakeOpenRouter([contentChunk('Oi', 'gen-x'), '[DONE]']);
    const requestId = randomUUID();

    const response = await send(chatApp(db, { fetch: openRouter.fetch }), ctx, 'Olá', requestId);

    expect(parseEvents(response.text).at(-1)).toEqual({ type: 'done', emptyResponse: false });
    const reservation = await db.doc(`reservations/${ctx.uid}_${requestId}`).get();
    expect(reservation.data()).toMatchObject({
      status: 'pending_cost',
      generationId: 'gen-x',
      deliveredText: true,
    });
  });

  it('erro no meio do stream: evento de erro, nada parcial entregue ou salvo e custo para a reconciliação', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const ctx = await setup();
    const openRouter = fakeOpenRouter([
      contentChunk('Parcial', 'gen-e'),
      {
        id: 'gen-e',
        model: 'm',
        error: { code: 502, message: 'provider' },
        choices: [{ delta: { content: '' }, finish_reason: 'error' }],
      },
    ]);
    const requestId = randomUUID();

    const response = await send(chatApp(db, { fetch: openRouter.fetch }), ctx, 'Olá', requestId);

    expect(parseEvents(response.text).at(-1)).toEqual({
      type: 'error',
      code: 'MODEL_UNAVAILABLE',
      message: 'Este modelo está indisponível no momento. Escolha outro modelo.',
    });
    expect(response.text).not.toContain('Parcial');
    expect((await messages(ctx.conversationId))[1]).toMatchObject({
      content: '',
      status: 'error',
    });
    expect((await db.doc(`reservations/${ctx.uid}_${requestId}`).get()).get('status')).toBe(
      'pending_cost',
    );
  });

  it('erro da OpenRouter antes do stream: libera a reserva, não grava mensagem e responde JSON', async () => {
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const ctx = await setup();
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(new Response('{}', { status: 503 }));
    const requestId = randomUUID();

    const response = await send(chatApp(db, { fetch }), ctx, 'Olá', requestId);

    expect(response.status).toBe(503);
    expect(codeOf(response)).toBe('MODEL_UNAVAILABLE');
    expect(await messages(ctx.conversationId)).toEqual([]);
    expect((await db.doc(`reservations/${ctx.uid}_${requestId}`).get()).get('status')).toBe(
      'released',
    );
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('sem saldo para o pior caso: 402 INSUFFICIENT_BALANCE sem chamar a OpenRouter', async () => {
    // Franquia de 100 nUSD não cobre 100 tokens de saída a 2 nUSD.
    const ctx = await setup({ plan: { ...TEST_PLAN, allowanceNanoUsd: 100 } });
    const fetch = vi.fn<typeof globalThis.fetch>();

    const response = await send(chatApp(db, { fetch }), ctx);

    expect(response.status).toBe(402);
    expect(response.body).toMatchObject({ code: 'INSUFFICIENT_BALANCE', topupAvailable: false });
    expect(fetch).not.toHaveBeenCalled();
    expect(await messages(ctx.conversationId)).toEqual([]);
  });

  it('com a cobrança ligada (#10), o 402 avisa que a recarga existe', async () => {
    const ctx = await setup({ plan: { ...TEST_PLAN, allowanceNanoUsd: 100 } });

    const response = await send(chatApp(db, { billingEnabled: true }), ctx);

    expect(response.status).toBe(402);
    expect(response.body).toMatchObject({ code: 'INSUFFICIENT_BALANCE', topupAvailable: true });
  });

  it('conversa acima do contexto efetivo: 400 CONTEXT_TOO_LONG sem reservar', async () => {
    const ctx = await setup();
    const fetch = vi.fn<typeof globalThis.fetch>();

    // Contexto do plano de teste: 1.000 tokens (~3.000 caracteres).
    const response = await send(chatApp(db, { fetch }), ctx, 'a'.repeat(3100));

    expect(response.status).toBe(400);
    expect(codeOf(response)).toBe('CONTEXT_TOO_LONG');
    expect(fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('modelo fora do mapeamento do plano: 403 MODEL_NOT_IN_PLAN sem reservar (#92)', async () => {
    const ctx = await setup();
    const outside = `model-outside-${randomUUID()}`;
    await db.doc(`models/${outside}`).set(testModel());
    const fetch = vi.fn<typeof globalThis.fetch>();

    const response = await send(chatApp(db, { fetch }), { ...ctx, modelId: outside });

    expect(response.status).toBe(403);
    expect(codeOf(response)).toBe('MODEL_NOT_IN_PLAN');
    expect(fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('a faixa do modelo não decide mais o plano: premium no mapeamento é aceito (#92)', async () => {
    const ctx = await setup({ model: testModel({ tier: 'premium' }) });

    const response = await send(
      chatApp(db, { fetch: fakeOpenRouter(reasoningUsage(null)).fetch }),
      ctx,
    );

    expect(response.status).toBe(200);
  });

  it('conversa de outro usuário: 404 CONVERSATION_NOT_FOUND', async () => {
    const ctx = await setup();
    const other = await chatUser(db);

    const response = await send(chatApp(db, { fetch: vi.fn() }), { ...ctx, auth: other.auth });

    expect(response.status).toBe(404);
    expect(codeOf(response)).toBe('CONVERSATION_NOT_FOUND');
  });

  it('mensagem acima de MAX_MESSAGE_CHARS: 413 MESSAGE_TOO_LONG sem reservar', async () => {
    const ctx = await setup();
    const fetch = vi.fn<typeof globalThis.fetch>();

    const response = await send(chatApp(db, { fetch }), ctx, 'a'.repeat(MAX_MESSAGE_CHARS + 1));

    expect(response.status).toBe(413);
    expect(response.body).toEqual({
      code: 'MESSAGE_TOO_LONG',
      message: 'Sua mensagem passou de 100.000 caracteres. Encurte e tente de novo.',
    });
    expect(fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('corpo inválido: 400 INVALID_REQUEST', async () => {
    const ctx = await setup();
    const response = await send(chatApp(db, { fetch: vi.fn() }), ctx, '   ');
    expect(response.status).toBe(400);
    expect(codeOf(response)).toBe('INVALID_REQUEST');
  });

  it('aplica o rate limit de mensagens do plano (429 RATE_LIMITED)', async () => {
    const ctx = await setup();
    await db.doc('config/rateLimits').set({
      messages: {
        free: { perMinute: 1, perHour: null },
        plus: { perMinute: 1, perHour: null },
        pro: { perMinute: 1, perHour: null },
      },
      messagesPerIpPerMinute: 100,
      profileCreationPerIp: { perHour: 5, perDay: 20 },
    });
    try {
      const openRouter = fakeOpenRouter([contentChunk('a'), ...usageChunk(0.0000001)]);
      const app = chatApp(db, { fetch: openRouter.fetch, now: () => NOW });
      await send(app, ctx);

      const response = await send(app, ctx);

      expect(response.status).toBe(429);
      expect(codeOf(response)).toBe('RATE_LIMITED');
      expect(openRouter.fetch).toHaveBeenCalledTimes(1);
    } finally {
      await db.doc('config/rateLimits').delete();
    }
  });
});

describe('cancelamento pelo cliente', () => {
  async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
    for (let i = 0; i < 100; i++) {
      const value = await read();
      if (done(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Tempo esgotado esperando o servidor.');
  }

  it('aborta a OpenRouter, não entrega nem grava a parcial e deixa o custo pendente', async () => {
    const ctx = await setup();
    let upstream: ReturnType<typeof controlledSse> | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
      upstream = controlledSse(init?.signal);
      upstream.push(contentChunk('Começo', 'gen-abort'));
      return Promise.resolve(upstream.response);
    });
    const server = chatApp(db, { fetch }).listen(0);
    const { port } = server.address() as AddressInfo;
    const requestId = randomUUID();
    const client = new AbortController();

    try {
      const response = await globalThis.fetch(
        `http://127.0.0.1:${String(port)}/conversations/${ctx.conversationId}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: ctx.auth,
            'Content-Type': 'application/json',
            'User-Agent': BROWSER_UA,
          },
          body: JSON.stringify({ requestId, modelId: ctx.modelId, content: 'Olá' }),
          signal: client.signal,
        },
      );
      const reader = (response.body as ReadableStream<Uint8Array>).getReader();
      let received = '';
      // A resposta fica retida até a verificação (#57): o cliente só vê o `start`.
      while (!received.includes('"type":"start"')) {
        const { value, done } = await reader.read();
        if (done) throw new Error(`Stream terminou sem o start: ${received}`);
        received += new TextDecoder().decode(value);
      }
      expect(received).not.toContain('Começo');
      client.abort();

      const reservation = await waitFor(
        () => db.doc(`reservations/${ctx.uid}_${requestId}`).get(),
        (doc) => doc.get('status') === 'pending_cost',
      );
      expect(reservation.data()).toMatchObject({ generationId: 'gen-abort', deliveredText: true });
      expect(upstream?.aborted).toBe(true);
      const [, assistant] = await waitFor(
        () => messages(ctx.conversationId),
        (list) => list.length === 2,
      );
      expect(assistant).toMatchObject({ content: '', status: 'interrupted' });
      expect((assistant?.['createdAt'] as Timestamp | undefined)?.toMillis()).toBeGreaterThan(0);
    } finally {
      server.close();
    }
  });

  it('desconexão durante a reserva libera a reserva sem chamar a OpenRouter', async () => {
    const ctx = await setup();
    const fetch = vi.fn<typeof globalThis.fetch>();
    const client = new AbortController();
    // `now()` é lido pelo rate limit, pela franquia, pela cota do Free e, por
    // último, pela reserva: o cliente desconecta enquanto a reserva acontece.
    let calls = 0;
    const now = () => {
      calls += 1;
      if (calls === 4) client.abort();
      return new Date();
    };
    const server = chatApp(db, { fetch, now }).listen(0);
    const { port } = server.address() as AddressInfo;
    const requestId = randomUUID();

    try {
      await globalThis
        .fetch(`http://127.0.0.1:${String(port)}/conversations/${ctx.conversationId}/messages`, {
          method: 'POST',
          headers: {
            Authorization: ctx.auth,
            'Content-Type': 'application/json',
            'User-Agent': BROWSER_UA,
          },
          body: JSON.stringify({ requestId, modelId: ctx.modelId, content: 'Olá' }),
          signal: client.signal,
        })
        .catch(() => undefined);

      const reservation = await waitFor(
        () => db.doc(`reservations/${ctx.uid}_${requestId}`).get(),
        (doc) => doc.get('status') === 'released',
      );
      expect(reservation.exists).toBe(true);
      expect(fetch).not.toHaveBeenCalled();
      expect(await messages(ctx.conversationId)).toEqual([]);
      expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
    } finally {
      server.close();
    }
  });

  it('grava o generationId na reserva no primeiro chunk, com o stream ainda aberto', async () => {
    const ctx = await setup();
    let upstream: ReturnType<typeof controlledSse> | undefined;
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
      upstream = controlledSse(init?.signal);
      upstream.push(contentChunk('Oi', 'gen-live'));
      return Promise.resolve(upstream.response);
    });
    const server = chatApp(db, { fetch }).listen(0);
    const { port } = server.address() as AddressInfo;
    const requestId = randomUUID();

    try {
      const pending = globalThis.fetch(
        `http://127.0.0.1:${String(port)}/conversations/${ctx.conversationId}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: ctx.auth,
            'Content-Type': 'application/json',
            'User-Agent': BROWSER_UA,
          },
          body: JSON.stringify({ requestId, modelId: ctx.modelId, content: 'Olá' }),
        },
      );

      const reservation = await waitFor(
        () => db.doc(`reservations/${ctx.uid}_${requestId}`).get(),
        (doc) => doc.get('generationId') === 'gen-live',
      );
      expect(reservation.get('status')).toBe('open');

      upstream?.push(...usageChunk(0.0000001, { id: 'gen-live' }));
      upstream?.end();
      await (await pending).text();
      expect((await db.doc(`reservations/${ctx.uid}_${requestId}`).get()).get('status')).toBe(
        'settled',
      );
    } finally {
      server.close();
    }
  });
});

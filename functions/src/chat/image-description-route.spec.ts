import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { estimateContextTokens, streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { createApp } from '../app';
import { readWallet } from '../billing/credits';
import { fakeVerifyIdToken } from '../testing/auth';
import { imageDescriptionWorstCaseNanoUsd, worstCaseNanoUsd } from '../billing/worst-case';
import { BROWSER_UA, chatApp, chatUser, seedChat, TEST_PLAN, testModel } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { jpegDataUrl, testImage } from '../testing/images';
import {
  clearImageDescription,
  describedImage,
  fakeImageDescriber,
  seedImageDescription,
  visionDescriptionModel,
} from '../testing/image-description';
import { contentChunk, sseResponse, usageChunk, type SseItem } from '../testing/openrouter';
import { fakeClassifier, seedSafetyConfig, type FakeVerdict } from '../testing/safety';
import { GENERATOR_POLICY } from '../safety/policy';
import {
  describedImageText,
  IMAGE_DESCRIPTION_MAX_CHARS,
  IMAGE_DESCRIPTION_MAX_TOKENS,
  IMAGE_DESCRIPTION_PROMPT,
  IMAGE_DESCRIPTION_TOKENS,
  imageStageRequestId,
  type ImageDescription,
} from './image-description';

/** UTF-16 bem formado: `encodeURIComponent` lança com substituto solto. */
function isWellFormed(text: string): boolean {
  try {
    encodeURIComponent(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * Imagem para modelo sem visão (#85): o backend converte a imagem em texto
 * com o modelo de visão de `config/imageDescription` (simulado) e manda a
 * descrição ao modelo escolhido. A conversão tem reserva própria (etapa),
 * acerto pelo `usage` e falha fechada. Nenhum teste chama a OpenRouter real.
 */
const db = testDb();
const NOW = new Date('2026-12-14T15:00:00Z');
/** Contexto folgado para a descrição; franquia que cobre a conversão e a resposta. */
const PLAN = { ...TEST_PLAN, contextTokens: 10_000 };
const POLICY_TOKENS = estimateContextTokens([GENERATOR_POLICY]);
const DESCRIPTION = 'Uma placa vermelha com a palavra PARE.';

interface WireMessage {
  role: string;
  content: unknown;
}

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

/** Resposta do modelo final; o usuário paga 150 nUSD (o resto é a política). */
function answer(text = 'É uma placa de PARE.'): SseItem[] {
  return [contentChunk(text), ...usageChunk((POLICY_TOKENS + 150) / 1e9)];
}

function fakeOpenRouter(items: readonly SseItem[] = answer()) {
  const bodies: { messages: WireMessage[] }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
    bodies.push(JSON.parse(init?.body as string) as { messages: WireMessage[] });
    return Promise.resolve(sseResponse(items));
  });
  return { fetch, bodies };
}

async function setup(model: object = testModel()) {
  const modelId = await seedChat(db, { plan: PLAN, model });
  await seedSafetyConfig(db);
  const visionModelId = await seedImageDescription(db);
  const user = await chatUser(db);
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  return { modelId, visionModelId, ...user, conversationId: conversation.id };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function app(
  openRouter: { fetch: typeof fetch },
  results?: Parameters<typeof fakeImageDescriber>[0],
  verdicts: readonly FakeVerdict[] = ['allow', 'allow'],
) {
  const describer = fakeImageDescriber(results);
  const classifier = fakeClassifier(verdicts);
  return {
    app: chatApp(db, {
      fetch: openRouter.fetch,
      safetyFetch: classifier.fetch,
      imageDescriber: describer.describer,
      now: () => NOW,
    }),
    describer,
    classifier,
  };
}

function send(
  target: Parameters<typeof request>[0],
  ctx: Pick<Ctx, 'auth' | 'modelId' | 'conversationId'>,
  body: { content?: string; images?: unknown[] },
  requestId: string = randomUUID(),
) {
  return request(target)
    .post(`/conversations/${ctx.conversationId}/messages`)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId, modelId: ctx.modelId, content: '', ...body });
}

async function reservation(uid: string, requestId: string) {
  return (await db.doc(`reservations/${uid}_${requestId}`).get()).data();
}

async function messages(conversationId: string) {
  const snapshot = await db
    .collection(`conversations/${conversationId}/messages`)
    .orderBy('position')
    .get();
  return snapshot.docs.map((doc) => doc.data());
}

afterAll(async () => {
  await clearImageDescription(db);
});

describe('imagem para modelo sem visão (#85)', () => {
  it('converte a imagem com o modelo de visão e manda só o texto ao modelo escolhido', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const image = testImage(jpegDataUrl());
    const { app: target, describer } = app(openRouter);

    const response = await send(target, ctx, { content: 'O que diz?', images: [image] });

    expect(response.status).toBe(200);
    expect(parseEvents(response.text).filter((e) => e.type === 'delta')).toEqual([
      { type: 'delta', text: 'É uma placa de PARE.' },
    ]);
    expect(describer.calls).toEqual([
      { model: { openrouterId: 'vendor/vision', tier: 'basic' }, dataUrl: image.dataUrl },
    ]);
    expect(openRouter.fetch).toHaveBeenCalledOnce();
    expect(openRouter.bodies[0]?.messages.at(-1)).toEqual({
      role: 'user',
      content: `O que diz?\n${describedImageText(DESCRIPTION)}`,
    });
  });

  it('grava a descrição no anexo; a mensagem do usuário guarda só o texto digitado', async () => {
    const ctx = await setup();

    await send(app(fakeOpenRouter()).app, ctx, { content: 'O que diz?', images: [testImage()] });

    const [user] = await messages(ctx.conversationId);
    expect(user?.['content']).toBe('O que diz?');
    const [attachment] = user?.['attachments'] as { id: string }[];
    const stored = await db
      .doc(`conversations/${ctx.conversationId}/attachments/${attachment?.id ?? ''}`)
      .get();
    expect(stored.get('description')).toBe(DESCRIPTION);
  });

  it('nos turnos seguintes reaproveita a descrição salva, sem nova conversão', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const { app: target, describer } = app(openRouter);
    await send(target, ctx, { content: 'O que diz?', images: [testImage()] });

    const response = await send(target, ctx, { content: 'E em inglês?' });

    expect(response.status).toBe(200);
    expect(describer.describe).toHaveBeenCalledOnce();
    expect(openRouter.bodies[1]?.messages.slice(1)).toEqual([
      { role: 'user', content: `O que diz?\n${describedImageText(DESCRIPTION)}` },
      { role: 'assistant', content: 'É uma placa de PARE.' },
      { role: 'user', content: 'E em inglês?' },
    ]);
  });

  it('corta a descrição no teto de caracteres antes de gravar e de mandar ao modelo', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const long = 'a'.repeat(IMAGE_DESCRIPTION_MAX_CHARS + 50);

    await send(app(openRouter, [describedImage({ text: long })]).app, ctx, {
      content: 'Leia',
      images: [testImage()],
    });

    const cut = 'a'.repeat(IMAGE_DESCRIPTION_MAX_CHARS);
    expect(openRouter.bodies[0]?.messages.at(-1)?.content).toBe(`Leia\n${describedImageText(cut)}`);
  });

  it('corte com emoji na fronteira grava e envia texto bem formado', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const text = `${'a'.repeat(IMAGE_DESCRIPTION_MAX_CHARS - 1)}😀`;

    await send(app(openRouter, [describedImage({ text })]).app, ctx, {
      content: 'Leia',
      images: [testImage()],
    });

    const [user] = await messages(ctx.conversationId);
    const [attachment] = user?.['attachments'] as { id: string }[];
    const stored = await db
      .doc(`conversations/${ctx.conversationId}/attachments/${attachment?.id ?? ''}`)
      .get();
    const description = stored.get('description') as string;
    expect(description).toBe('a'.repeat(IMAGE_DESCRIPTION_MAX_CHARS - 1));
    expect(isWellFormed(description)).toBe(true);
    const sent = openRouter.bodies[0]?.messages.at(-1)?.content as string;
    expect(isWellFormed(sent)).toBe(true);
  });

  it('reserva a conversão como etapa própria e acerta pelo usage dela', async () => {
    const ctx = await setup();
    const requestId = randomUUID();

    await send(
      app(fakeOpenRouter()).app,
      ctx,
      { content: 'Olá', images: [testImage()] },
      requestId,
    );

    const stage = await reservation(ctx.uid, imageStageRequestId(requestId, 0));
    expect(stage).toMatchObject({
      stageOf: requestId,
      status: 'settled',
      costNanoUsd: 120,
      worstCaseNanoUsd: imageDescriptionWorstCaseNanoUsd({
        model: {
          modelId: ctx.visionModelId,
          promptNanoUsdPerMTokens: 1_000_000,
          completionNanoUsdPerMTokens: 2_000_000,
        },
        promptTokens: estimateContextTokens([IMAGE_DESCRIPTION_PROMPT]),
        maxTokens: IMAGE_DESCRIPTION_MAX_TOKENS,
      }),
    });
    const usage = await db
      .doc(`users/${ctx.uid}/ledger/${imageStageRequestId(requestId, 0)}_usage`)
      .get();
    expect(usage.data()).toMatchObject({ amountMicropoints: -120, model: 'served/vision' });
    expect(await reservation(ctx.uid, requestId)).toMatchObject({ status: 'settled' });
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('a reserva do modelo final conta o teto da descrição no lugar dos tokens da imagem', async () => {
    const ctx = await setup();
    const requestId = randomUUID();

    await send(
      app(fakeOpenRouter()).app,
      ctx,
      { content: 'Olá', images: [testImage()] },
      requestId,
    );

    // Modelo de teste: 1 nUSD por token de entrada e 2 por token de saída.
    const expected = worstCaseNanoUsd({
      inputTokens: estimateContextTokens(['Olá']) + IMAGE_DESCRIPTION_TOKENS,
      maxTokens: PLAN.maxTokens,
      models: [
        { modelId: ctx.modelId, promptNanoUsdPerMTokens: 1e6, completionNanoUsdPerMTokens: 2e6 },
      ],
    });
    expect((await reservation(ctx.uid, requestId))?.['worstCaseNanoUsd']).toBe(expected);
  });

  it('conversão sem usage fica pending_cost com o generationId, para a reconciliação', async () => {
    const ctx = await setup();
    const requestId = randomUUID();

    await send(
      app(fakeOpenRouter(), [describedImage({ usage: null })]).app,
      ctx,
      { content: 'Olá', images: [testImage()] },
      requestId,
    );

    expect(await reservation(ctx.uid, imageStageRequestId(requestId, 0))).toMatchObject({
      status: 'pending_cost',
      generationId: 'gen-vision',
    });
  });

  it.each<[string, ImageDescription | 'throw']>([
    ['falha do provedor com usage', describedImage({ failed: true, text: '' })],
    ['descrição vazia', describedImage({ text: '   ' })],
    ['exceção do conversor', 'throw'],
  ])(
    '%s: 422 IMAGE_DESCRIPTION_FAILED, sem chamar o modelo nem gravar, e estorna a conversão',
    async (_case, result) => {
      const ctx = await setup();
      const openRouter = fakeOpenRouter();
      const requestId = randomUUID();

      const response = await send(
        app(openRouter, [result]).app,
        ctx,
        { content: 'Olá', images: [testImage()] },
        requestId,
      );

      expect(response.status).toBe(422);
      expect(response.body).toEqual({
        code: 'IMAGE_DESCRIPTION_FAILED',
        message: 'Não foi possível ler a imagem. Tente de novo ou escolha um modelo com visão.',
      });
      expect(openRouter.fetch).not.toHaveBeenCalled();
      expect(await messages(ctx.conversationId)).toEqual([]);
      expect(await reservation(ctx.uid, requestId)).toMatchObject({ status: 'released' });
      const stage = await reservation(ctx.uid, imageStageRequestId(requestId, 0));
      expect(['settled', 'released']).toContain(stage?.['status']);
      const after = await readWallet(db, ctx.uid);
      expect(after.heldMicropoints).toBe(0);
      // Fator de teste 1 nUSD = 1 microponto: a franquia do dia fica inteira.
      expect(after.franchiseMicropoints).toBe(PLAN.allowanceNanoUsd);
    },
  );

  it('falha com usage deixa o custo real e o estorno no ledger', async () => {
    const ctx = await setup();
    const requestId = randomUUID();

    await send(
      app(fakeOpenRouter(), [describedImage({ text: '' })]).app,
      ctx,
      { content: 'Olá', images: [testImage()] },
      requestId,
    );

    const id = imageStageRequestId(requestId, 0);
    const ledger = db.collection(`users/${ctx.uid}/ledger`);
    expect((await ledger.doc(`${id}_usage`).get()).get('amountMicropoints')).toBe(-120);
    expect((await ledger.doc(`${id}_refund`).get()).get('amountMicropoints')).toBe(120);
  });

  it.each([
    ['sem config/imageDescription', () => clearImageDescription(db)],
    [
      'com modelo de conversão sem visão',
      () => seedImageDescription(db, visionDescriptionModel({ inputModalities: ['text'] })),
    ],
  ])('%s: 422 IMAGE_DESCRIPTION_FAILED sem reservar nem converter', async (_case, configure) => {
    const ctx = await setup();
    await configure();
    const requestId = randomUUID();
    const { app: target, describer } = app(fakeOpenRouter());

    const response = await send(target, ctx, { content: 'Olá', images: [testImage()] }, requestId);

    expect(response.status).toBe(422);
    expect((response.body as { code: string }).code).toBe('IMAGE_DESCRIPTION_FAILED');
    expect(describer.describe).not.toHaveBeenCalled();
    expect(await reservation(ctx.uid, requestId)).toBeUndefined();
  });

  it('modelo com visão segue recebendo image_url direto, sem conversão (sem regressão)', async () => {
    const ctx = await setup(testModel({ inputModalities: ['text', 'image'] }));
    const openRouter = fakeOpenRouter();
    const image = testImage();
    const requestId = randomUUID();
    const { app: target, describer } = app(openRouter);

    const response = await send(target, ctx, { content: 'Veja', images: [image] }, requestId);

    expect(response.status).toBe(200);
    expect(describer.describe).not.toHaveBeenCalled();
    expect(openRouter.bodies[0]?.messages.at(-1)).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'Veja' },
        { type: 'image_url', image_url: { url: image.dataUrl } },
      ],
    });
    expect(await reservation(ctx.uid, imageStageRequestId(requestId, 0))).toBeUndefined();
  });

  it('classificador: a entrada vê o marcador, a saída é sempre classificada e vê a descrição', async () => {
    const ctx = await setup();
    // "senha" marca a entrada; a saída é classificada por causa da imagem.
    const { app: target, classifier } = app(fakeOpenRouter(), undefined, ['allow', 'allow']);

    const response = await send(target, ctx, {
      content: 'qual a senha na foto?',
      images: [testImage()],
    });

    expect(response.status).toBe(200);
    const [input, output] = classifier.payloads();
    expect(input).toContain('[imagem]');
    expect(input).not.toContain(DESCRIPTION);
    expect(output).toContain('ETAPA: saida');
    expect(output).toContain(DESCRIPTION);
  });

  it('com conversão disponível, o 402 também sugere modelo sem visão que cabe no saldo', async () => {
    // Preço por imagem acima da franquia de teste (1.000.000 nUSD): não cabe.
    const ctx = await setup(
      testModel({ inputModalities: ['text', 'image'], imageNanoUsdPerImage: 5_000_000 }),
    );
    const textCheap = `model-text-${randomUUID()}`;
    await db.doc(`models/${textCheap}`).set(testModel());

    const response = await send(app(fakeOpenRouter()).app, ctx, {
      content: 'Olá',
      images: [testImage()],
    });

    expect(response.status).toBe(402);
    const { alternativeModels } = response.body as { alternativeModels: string[] };
    expect(alternativeModels).toContain(textCheap);
    expect(alternativeModels).not.toContain(ctx.modelId);
  });
});

describe('alternativas do 402 com imagem no histórico (#85)', () => {
  const VISION = { inputModalities: ['text', 'image'] };

  async function newModel(model: object): Promise<string> {
    const id = `model-${randomUUID()}`;
    await db.doc(`models/${id}`).set(model);
    return id;
  }

  it('pedido com visão e imagem só no histórico: modelo sem visão é avaliado sem conversão', async () => {
    const ctx = await setup(testModel(VISION));
    const { app: target } = app(fakeOpenRouter());
    await send(target, ctx, { content: 'Veja', images: [testImage()] });
    // Conversão caríssima: se fosse somada, o modelo sem visão não caberia.
    await seedImageDescription(db, visionDescriptionModel({ promptNanoUsdPerMTokens: 1e12 }));
    const expensive = await newModel(testModel({ ...VISION, imageNanoUsdPerImage: 5_000_000 }));
    const textCheap = await newModel(testModel());

    const response = await send(target, { ...ctx, modelId: expensive }, { content: 'E agora?' });

    expect(response.status).toBe(402);
    const { alternativeModels } = response.body as { alternativeModels: string[] };
    expect(alternativeModels).toContain(textCheap);
    expect(alternativeModels).not.toContain(expensive);
  });

  it('pedido sem visão: modelo com visão é avaliado com as imagens do histórico e a nova', async () => {
    const ctx = await setup();
    const { app: target } = app(fakeOpenRouter(), [describedImage(), describedImage()]);
    await send(target, ctx, { content: 'Veja', images: [testImage()] });
    const expensive = await newModel(testModel({ completionNanoUsdPerMTokens: 2e13 }));
    // Franquia de teste de 1.000.000 nUSD: duas imagens a 300 mil cabem, a 600 mil não.
    const visionFits = await newModel(testModel({ ...VISION, imageNanoUsdPerImage: 300_000 }));
    const visionTooDear = await newModel(testModel({ ...VISION, imageNanoUsdPerImage: 600_000 }));

    const response = await send(
      target,
      { ...ctx, modelId: expensive },
      { content: 'E esta?', images: [testImage()] },
    );

    expect(response.status).toBe(402);
    const { alternativeModels } = response.body as { alternativeModels: string[] };
    expect(alternativeModels).toContain(visionFits);
    expect(alternativeModels).not.toContain(visionTooDear);
  });
});

describe('conversor padrão do app (#85)', () => {
  it('sem conversor injetado, o app converte pela OpenRouter com o modelo de config/imageDescription', async () => {
    const ctx = await setup();
    const bodies: { model: string; messages: WireMessage[] }[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
      const body = JSON.parse(init?.body as string) as { model: string; messages: WireMessage[] };
      bodies.push(body);
      const vision = body.model === 'vendor/vision';
      return Promise.resolve(
        sseResponse(
          vision
            ? [contentChunk(DESCRIPTION, 'gen-v'), ...usageChunk(0.00000012, { id: 'gen-v' })]
            : answer(),
        ),
      );
    });
    const classifier = fakeClassifier(['allow', 'allow']);
    const target = createApp({
      db,
      verifyIdToken: fakeVerifyIdToken,
      ipHashSecret: () => 'segredo-de-teste',
      sendOobEmail: () => Promise.resolve(),
      openrouterApiKey: () => 'sk-test',
      openrouterFetch: fetch,
      safetyApiKey: () => 'sk-safety-test',
      safetyFetch: classifier.fetch,
      now: () => NOW,
    });

    const response = await send(target, ctx, { content: 'O que diz?', images: [testImage()] });

    expect(response.status).toBe(200);
    expect(bodies.map((body) => body.model)).toEqual(['vendor/vision', 'vendor/basic-model']);
    expect(bodies[1]?.messages.at(-1)).toEqual({
      role: 'user',
      content: `O que diz?\n${describedImageText(DESCRIPTION)}`,
    });
  });
});

describe('cancelamento durante a conversão (#85)', () => {
  async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
    for (let i = 0; i < 100; i++) {
      const value = await read();
      if (done(value)) return value;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Tempo esgotado esperando o servidor.');
  }

  it('cancela a conversão, não chama o modelo final e deixa o custo da conversão pendente', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const { app: target, describer } = app(openRouter, ['hang']);
    const server = target.listen(0);
    const { port } = server.address() as AddressInfo;
    const requestId = randomUUID();
    const client = new AbortController();

    try {
      const sent = globalThis
        .fetch(`http://127.0.0.1:${String(port)}/conversations/${ctx.conversationId}/messages`, {
          method: 'POST',
          headers: {
            Authorization: ctx.auth,
            'Content-Type': 'application/json',
            'User-Agent': BROWSER_UA,
          },
          body: JSON.stringify({
            requestId,
            modelId: ctx.modelId,
            content: 'Olá',
            images: [testImage()],
          }),
          signal: client.signal,
        })
        .catch(() => undefined);
      await waitFor(
        () => Promise.resolve(describer.describe.mock.calls.length),
        (calls) => calls === 1,
      );
      client.abort();
      await sent;

      const stage = await waitFor(
        () => reservation(ctx.uid, imageStageRequestId(requestId, 0)),
        (data) => data?.['status'] === 'pending_cost',
      );
      expect(stage).toMatchObject({ generationId: 'gen-vision' });
      await waitFor(
        () => reservation(ctx.uid, requestId),
        (data) => data?.['status'] === 'released',
      );
      expect(openRouter.fetch).not.toHaveBeenCalled();
      expect(await messages(ctx.conversationId)).toEqual([]);
    } finally {
      server.close();
    }
  });

  it('grava o generationId na reserva da etapa no primeiro chunk, com a conversão em andamento', async () => {
    const ctx = await setup();
    const { app: target } = app(fakeOpenRouter(), ['generation-hang']);
    const server = target.listen(0);
    const { port } = server.address() as AddressInfo;
    const requestId = randomUUID();
    const client = new AbortController();

    try {
      const sent = globalThis
        .fetch(`http://127.0.0.1:${String(port)}/conversations/${ctx.conversationId}/messages`, {
          method: 'POST',
          headers: {
            Authorization: ctx.auth,
            'Content-Type': 'application/json',
            'User-Agent': BROWSER_UA,
          },
          body: JSON.stringify({
            requestId,
            modelId: ctx.modelId,
            content: 'Olá',
            images: [testImage()],
          }),
          signal: client.signal,
        })
        .catch(() => undefined);

      // Se a instância cair agora, a reconciliação acha a geração da etapa.
      const stage = await waitFor(
        () => reservation(ctx.uid, imageStageRequestId(requestId, 0)),
        (data) => data?.['generationId'] === 'gen-vision',
      );
      expect(stage).toMatchObject({ status: 'open', generationId: 'gen-vision' });

      client.abort();
      await sent;
      await waitFor(
        () => reservation(ctx.uid, imageStageRequestId(requestId, 0)),
        (data) => data?.['status'] === 'pending_cost',
      );
    } finally {
      server.close();
    }
  });
});

import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import {
  estimateContextTokens,
  IMAGE_TOKENS_ESTIMATE,
  MAX_IMAGE_BYTES,
  streamEventSchema,
  type StreamEvent,
} from '@ai-chat/shared';
import { BROWSER_UA, chatApp, chatUser, seedChat, TEST_PLAN, testModel } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { jpegDataUrl, pngDataUrl, testImage } from '../testing/images';
import { contentChunk, sseResponse, usageChunk, type SseItem } from '../testing/openrouter';
import { fakeClassifier, seedSafetyConfig, type FakeVerdict } from '../testing/safety';
import { GENERATOR_POLICY } from '../safety/policy';
import { appendUserMessage, saveAssistantMessage } from './conversations';

/**
 * Imagem no chat (#83): o envio com imagem chega à OpenRouter (simulada) como
 * `content` multimodal, grava o anexo e reserva o pior caso com os tokens da
 * imagem. Nenhum teste chama a OpenRouter real.
 */
const db = testDb();
const NOW = new Date('2026-12-14T15:00:00Z');
/** Contexto folgado: cabe a estimativa de uma imagem (3.000 tokens). */
const PLAN = { ...TEST_PLAN, contextTokens: 10_000 };
const VISION = { inputModalities: ['text', 'image'] };
const POLICY_TOKENS = estimateContextTokens([GENERATOR_POLICY]);

type Part = { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };
interface WireMessage {
  role: string;
  content: string | Part[];
}

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

function bodyOf(response: request.Response): { code?: string; message?: string } {
  return response.body as { code?: string; message?: string };
}

function fakeOpenRouter(items: readonly SseItem[] = answer()) {
  const bodies: { messages: WireMessage[] }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
    bodies.push(JSON.parse(init?.body as string) as { messages: WireMessage[] });
    return Promise.resolve(sseResponse(items));
  });
  return { fetch, bodies };
}

/** Resposta do modelo; o usuário paga 150 nUSD (o resto é a política). */
function answer(text = 'Vejo um gato.'): SseItem[] {
  return [contentChunk(text), ...usageChunk((POLICY_TOKENS + 150) / 1e9)];
}

async function setup(model: object = testModel(VISION)) {
  const modelId = await seedChat(db, { plan: PLAN, model });
  await seedSafetyConfig(db);
  const user = await chatUser(db);
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  return { modelId, ...user, conversationId: conversation.id };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function app(openRouter: { fetch: typeof fetch }, verdicts: readonly FakeVerdict[] = ['allow']) {
  const classifier = fakeClassifier(verdicts);
  return {
    app: chatApp(db, { fetch: openRouter.fetch, safetyFetch: classifier.fetch, now: () => NOW }),
    classifier,
  };
}

function send(
  target: Parameters<typeof request>[0],
  ctx: Pick<Ctx, 'auth' | 'modelId'> & { conversationId: string | null },
  body: { content?: string; images?: unknown[] },
  requestId: string = randomUUID(),
) {
  const path =
    ctx.conversationId === null ? '/messages' : `/conversations/${ctx.conversationId}/messages`;
  return request(target)
    .post(path)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId, modelId: ctx.modelId, content: '', ...body });
}

/** Grava, para cada texto, uma mensagem com imagem já respondida na conversa. */
async function seedImageHistory(
  { uid, modelId, conversationId }: Pick<Ctx, 'uid' | 'modelId' | 'conversationId'>,
  contents: readonly string[],
): Promise<void> {
  for (const content of contents) {
    const base = { requestId: randomUUID(), modelId };
    const image = { ...testImage(), mimeType: 'image/jpeg' as const };
    const slots = await appendUserMessage(
      db,
      uid,
      conversationId,
      { ...base, content, images: [image] },
      NOW,
    );
    await saveAssistantMessage(
      db,
      conversationId,
      slots,
      { ...base, content: 'Resposta', status: 'complete', servedModel: null },
      NOW,
    );
  }
}

async function userMessages(conversationId: string) {
  const snapshot = await db
    .collection(`conversations/${conversationId}/messages`)
    .where('role', '==', 'user')
    .get();
  return snapshot.docs.map((doc) => doc.data());
}

async function reservation(uid: string, requestId: string) {
  return (await db.doc(`reservations/${uid}_${requestId}`).get()).data();
}

describe('imagem sem config/safety (#104)', () => {
  it('503 SAFETY_UNAVAILABLE antes de reservar, gerar ou gravar', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const ctx = await setup();
    await db.doc('config/safety').delete();
    const openRouter = fakeOpenRouter();
    const { app: target, classifier } = app(openRouter);
    const requestId = randomUUID();

    const response = await send(target, ctx, { content: 'Oi', images: [testImage()] }, requestId);

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'SAFETY_UNAVAILABLE' });
    expect(openRouter.fetch).not.toHaveBeenCalled();
    expect(classifier.fetch).not.toHaveBeenCalled();
    expect(await reservation(ctx.uid, requestId)).toBeUndefined();
    expect(await userMessages(ctx.conversationId)).toEqual([]);
    expect(error).toHaveBeenCalledWith('safety.config_missing', { requestId });
    error.mockRestore();
  });
});

describe('POST /conversations/:id/messages com imagem (#83)', () => {
  it('envia texto e imagem como content multimodal à OpenRouter e entrega a resposta', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const image = testImage(jpegDataUrl());

    const response = await send(app(openRouter).app, ctx, {
      content: 'O que tem na foto?',
      images: [image],
    });

    expect(response.status).toBe(200);
    expect(parseEvents(response.text).filter((e) => e.type === 'delta')).toEqual([
      { type: 'delta', text: 'Vejo um gato.' },
    ]);
    const messages = openRouter.bodies[0]?.messages ?? [];
    expect(messages[0]).toEqual({ role: 'system', content: GENERATOR_POLICY });
    expect(messages.at(-1)).toEqual({
      role: 'user',
      content: [
        { type: 'text', text: 'O que tem na foto?' },
        { type: 'image_url', image_url: { url: image.dataUrl } },
      ],
    });
  });

  it('grava a imagem como anexo da mensagem do usuário', async () => {
    const ctx = await setup();
    const image = testImage(pngDataUrl());

    await send(app(fakeOpenRouter()).app, ctx, { content: 'Veja', images: [image] });

    const [message] = await userMessages(ctx.conversationId);
    const attachments = message?.['attachments'] as { id: string }[];
    expect(attachments).toEqual([
      { id: expect.any(String) as string, mimeType: 'image/png', width: 800, height: 600 },
    ]);
    const stored = await db
      .doc(`conversations/${ctx.conversationId}/attachments/${attachments[0]?.id ?? ''}`)
      .get();
    expect(stored.get('dataUrl')).toBe(image.dataUrl);
  });

  it('aceita envio só com imagem (sem texto) e o chat novo ganha o título "Imagem"', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const image = testImage();

    const response = await send(
      app(openRouter).app,
      { ...ctx, conversationId: null },
      { content: '   ', images: [image] },
    );

    expect(response.status).toBe(200);
    expect(openRouter.bodies[0]?.messages.at(-1)).toEqual({
      role: 'user',
      content: [{ type: 'image_url', image_url: { url: image.dataUrl } }],
    });
    const start = parseEvents(response.text)[0];
    const conversationId = start?.type === 'start' ? start.conversationId : '';
    expect((await db.doc(`conversations/${conversationId}`).get()).get('title')).toBe('Imagem');
  });

  it('reserva o pior caso com os tokens estimados da imagem e o preço por imagem', async () => {
    const ctx = await setup(testModel({ ...VISION, imageNanoUsdPerImage: 1000 }));
    const textOnly = randomUUID();
    const withImage = randomUUID();
    const { app: target } = app(fakeOpenRouter());

    await send(target, ctx, { content: 'Olá' }, textOnly);
    await send(target, ctx, { content: 'Olá', images: [testImage()] }, withImage);

    const before = (await reservation(ctx.uid, textOnly))?.['worstCaseNanoUsd'] as number;
    const after = (await reservation(ctx.uid, withImage))?.['worstCaseNanoUsd'] as number;
    // Modelo de teste: 1 nUSD por token de entrada. A 2ª mensagem também leva
    // o histórico ("Olá" e a resposta) no contexto.
    const history = estimateContextTokens(['Olá', 'Vejo um gato.']);
    expect(after - before).toBe(history + IMAGE_TOKENS_ESTIMATE + 1000);
  });

  it('acerta pelo custo real do usage, como no envio só de texto', async () => {
    const ctx = await setup();
    const requestId = randomUUID();

    await send(
      app(fakeOpenRouter()).app,
      ctx,
      { content: 'Olá', images: [testImage()] },
      requestId,
    );

    expect(await reservation(ctx.uid, requestId)).toMatchObject({ status: 'settled' });
    const usage = await db.doc(`users/${ctx.uid}/ledger/${requestId}_usage`).get();
    expect(usage.get('amountMicropoints')).toBe(-150);
  });

  it('modelo sem visão: 422 IMAGE_NOT_SUPPORTED sem reservar nem chamar a OpenRouter', async () => {
    const ctx = await setup(testModel());
    const openRouter = fakeOpenRouter();
    const requestId = randomUUID();

    const response = await send(
      app(openRouter).app,
      ctx,
      { content: 'Olá', images: [testImage()] },
      requestId,
    );

    expect(response.status).toBe(422);
    expect(bodyOf(response)).toEqual({
      code: 'IMAGE_NOT_SUPPORTED',
      message:
        'O modelo escolhido não aceita imagens. Escolha um modelo com visão ou remova a imagem.',
    });
    expect(openRouter.fetch).not.toHaveBeenCalled();
    expect(await reservation(ctx.uid, requestId)).toBeUndefined();
    expect(await userMessages(ctx.conversationId)).toEqual([]);
  });

  it('formato não aceito: 422 INVALID_IMAGE em pt-BR, sem reservar', async () => {
    const ctx = await setup();
    const requestId = randomUUID();
    const gif = `data:image/gif;base64,${Buffer.from('GIF89a').toString('base64')}`;

    const response = await send(
      app(fakeOpenRouter()).app,
      ctx,
      { content: 'Olá', images: [testImage(gif)] },
      requestId,
    );

    expect(response.status).toBe(422);
    expect(bodyOf(response)).toEqual({
      code: 'INVALID_IMAGE',
      message: 'Formato de imagem não aceito. Use PNG, JPEG ou WebP.',
    });
    expect(await reservation(ctx.uid, requestId)).toBeUndefined();
  });

  it('imagem acima de 700 KB: 413 IMAGE_TOO_LARGE em pt-BR, sem reservar', async () => {
    const ctx = await setup();
    const requestId = randomUUID();

    const response = await send(
      app(fakeOpenRouter()).app,
      ctx,
      { content: 'Olá', images: [testImage(jpegDataUrl(MAX_IMAGE_BYTES + 1))] },
      requestId,
    );

    expect(response.status).toBe(413);
    expect(bodyOf(response).code).toBe('IMAGE_TOO_LARGE');
    expect(await reservation(ctx.uid, requestId)).toBeUndefined();
  });

  it('mais de uma imagem: 400 INVALID_REQUEST antes de validar cada imagem', async () => {
    const ctx = await setup();

    const response = await send(app(fakeOpenRouter()).app, ctx, {
      content: 'Olá',
      images: [testImage(), testImage(jpegDataUrl(MAX_IMAGE_BYTES + 1))],
    });

    expect(response.status).toBe(400);
    expect(bodyOf(response).code).toBe('INVALID_REQUEST');
  });

  it('mais de uma imagem: 400 INVALID_REQUEST', async () => {
    const ctx = await setup();

    const response = await send(app(fakeOpenRouter()).app, ctx, {
      content: 'Olá',
      images: [testImage(), testImage()],
    });

    expect(response.status).toBe(400);
    expect(bodyOf(response).code).toBe('INVALID_REQUEST');
  });

  it('a imagem conta no limite de contexto do plano (400 CONTEXT_TOO_LONG)', async () => {
    const modelId = await seedChat(db, { plan: TEST_PLAN, model: testModel(VISION) });
    const user = await chatUser(db);

    const response = await send(
      app(fakeOpenRouter()).app,
      { ...user, modelId, conversationId: null },
      { content: 'Olá', images: [testImage()] },
    );

    expect(response.status).toBe(400);
    expect(bodyOf(response).code).toBe('CONTEXT_TOO_LONG');
  });

  it('mensagem só com texto depois de uma imagem: o histórico leva "[imagem]", sem image_url (#105)', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const { app: target } = app(openRouter);
    await send(target, ctx, { content: 'Veja', images: [testImage(pngDataUrl())] });
    const getAll = vi.spyOn(db, 'getAll');

    const response = await send(target, ctx, { content: 'E a cor?' });

    const read = getAll.mock.calls.flat().map((ref) => ('path' in ref ? ref.path : ''));
    getAll.mockRestore();
    expect(response.status).toBe(200);
    expect(openRouter.bodies[1]?.messages.slice(1)).toEqual([
      { role: 'user', content: 'Veja\n[imagem]' },
      { role: 'assistant', content: 'Vejo um gato.' },
      { role: 'user', content: 'E a cor?' },
    ]);
    // Os anexos antigos nem são lidos do Firestore.
    expect(read.filter((path) => path.includes('/attachments/'))).toEqual([]);
  });

  it('imagem só no histórico não conta na reserva nem força a classificação da saída (#105)', async () => {
    const ctx = await setup(testModel({ ...VISION, imageNanoUsdPerImage: 1000 }));
    await seedImageHistory(ctx, ['Veja']);
    const requestId = randomUUID();
    const { app: target, classifier } = app(fakeOpenRouter(), []);

    const response = await send(target, ctx, { content: 'E a cor?' }, requestId);

    expect(parseEvents(response.text).at(-1)).toEqual({ type: 'done', emptyResponse: false });
    // 1 nUSD por token de entrada e 2 por token de saída, sem preço de imagem.
    expect((await reservation(ctx.uid, requestId))?.['worstCaseNanoUsd']).toBe(
      estimateContextTokens(['Veja\n[imagem]', 'Resposta', 'E a cor?']) + 2 * PLAN.maxTokens,
    );
    expect(classifier.fetch).not.toHaveBeenCalled();
  });

  it('imagem só no histórico não conta na cota do Free: o 402 sugere também modelo sem visão (#105)', async () => {
    const ctx = await setup();
    const expensive = `model-expensive-${randomUUID()}`;
    const text = `model-text-${randomUUID()}`;
    // 100 tokens de saída custam 2.000.000 nUSD: acima da cota de teste.
    await db
      .doc(`models/${expensive}`)
      .set(testModel({ ...VISION, completionNanoUsdPerMTokens: 20_000_000_000 }));
    await db.doc(`models/${text}`).set(testModel());
    await db.doc('plans/free').set({ ...PLAN, models: { gpt: expensive, gemini: text } });
    await db.doc('plans/plus').set({ ...PLAN, allowanceNanoUsd: 0, models: { gpt: ctx.modelId } });
    await db.doc(`users/${ctx.uid}`).update({ planId: 'plus' });
    await seedImageHistory(ctx, ['Veja']);

    const response = await send(
      app(fakeOpenRouter(), []).app,
      { ...ctx, modelId: expensive },
      { content: 'E a cor?' },
    );

    expect(response.status).toBe(402);
    expect((response.body as { alternativeModels: string[] }).alternativeModels).toEqual([text]);
  });

  describe.each(['free', 'plus'] as const)(
    'duas imagens no histórico, no limite de 4.000 tokens do Free (%s, #105)',
    (planId) => {
      const FREE = { ...TEST_PLAN, contextTokens: 4000 };

      /** Plus sem saldo: cai no `free_quota`, com os modelos e os limites do Free. */
      async function withTwoImages() {
        const ctx = await setup();
        await db.doc('plans/free').set({ ...FREE, models: { gpt: ctx.modelId } });
        await db.doc('plans/plus').set({
          ...TEST_PLAN,
          contextTokens: 100_000,
          allowanceNanoUsd: 0,
          models: { claude: ctx.modelId },
        });
        await db.doc(`users/${ctx.uid}`).update({ planId });
        await seedImageHistory(ctx, ['Primeira', 'Segunda']);
        return ctx;
      }

      const HISTORY = [
        { role: 'user', content: 'Primeira\n[imagem]' },
        { role: 'assistant', content: 'Resposta' },
        { role: 'user', content: 'Segunda\n[imagem]' },
        { role: 'assistant', content: 'Resposta' },
      ];

      it('nova mensagem com imagem passa, e só ela leva image_url', async () => {
        const ctx = await withTwoImages();
        const openRouter = fakeOpenRouter();
        const image = testImage(pngDataUrl(128));
        const requestId = randomUUID();

        const response = await send(
          app(openRouter).app,
          ctx,
          { content: 'Terceira', images: [image] },
          requestId,
        );

        expect(bodyOf(response).code).toBeUndefined();
        expect(response.status).toBe(200);
        expect(openRouter.bodies[0]?.messages.slice(1)).toEqual([
          ...HISTORY,
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Terceira' },
              { type: 'image_url', image_url: { url: image.dataUrl } },
            ],
          },
        ]);
        expect((await reservation(ctx.uid, requestId))?.['worstCaseNanoUsd']).toBe(
          estimateContextTokens([...HISTORY.map((m) => m.content), 'Terceira']) +
            IMAGE_TOKENS_ESTIMATE +
            2 * FREE.maxTokens,
        );
      });

      it('nova mensagem só com texto passa, sem nenhum image_url', async () => {
        const ctx = await withTwoImages();
        const openRouter = fakeOpenRouter();

        const response = await send(app(openRouter, []).app, ctx, { content: 'E agora?' });

        expect(bodyOf(response).code).toBeUndefined();
        expect(response.status).toBe(200);
        expect(openRouter.bodies[0]?.messages.slice(1)).toEqual([
          ...HISTORY,
          { role: 'user', content: 'E agora?' },
        ]);
      });
    },
  );

  it('anexo do histórico que sumiu do Firestore vira o marcador "[imagem]", nunca texto vazio', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const { app: target } = app(openRouter, ['allow', 'allow']);

    await send(target, ctx, { content: '', images: [testImage()] });
    const attachments = await db
      .collection(`conversations/${ctx.conversationId}/attachments`)
      .get();
    await Promise.all(attachments.docs.map((doc) => doc.ref.delete()));
    await send(target, ctx, { content: 'E agora?' });

    expect(openRouter.bodies[1]?.messages[1]).toEqual({ role: 'user', content: '[imagem]' });
  });

  it('anexo legado com descrição salva (#85) abre e segue: a descrição é ignorada (#92)', async () => {
    const ctx = await setup();
    const openRouter = fakeOpenRouter();
    const { app: target } = app(openRouter);
    await send(target, ctx, { content: 'Veja', images: [testImage()] });
    // Campo gravado pela conversão da #85, que não existe mais; nada o migra.
    const [legacy] = (await db.collection(`conversations/${ctx.conversationId}/attachments`).get())
      .docs;
    await legacy?.ref.update({ description: 'DESCRICAO-LEGADA de um gato preto' });

    const response = await send(target, ctx, { content: 'E agora?' });

    expect(response.status).toBe(200);
    const body = JSON.stringify(openRouter.bodies[1]);
    expect(body).not.toContain('DESCRICAO-LEGADA');
    expect(openRouter.bodies[1]?.messages[1]).toEqual({ role: 'user', content: 'Veja\n[imagem]' });
    expect((await legacy?.ref.get())?.get('description')).toBe('DESCRICAO-LEGADA de um gato preto');
  });

  it('com modelo sem visão, a imagem do histórico vira o texto "[imagem]"', async () => {
    const ctx = await setup();
    const textModel = `model-text-${randomUUID()}`;
    await db.doc(`models/${textModel}`).set(testModel());
    await db.doc('plans/free').update({ 'models.claude': textModel });
    const openRouter = fakeOpenRouter();
    const { app: target } = app(openRouter, ['allow', 'allow']);

    await send(target, ctx, { content: 'Veja', images: [testImage()] });
    const response = await send(target, { ...ctx, modelId: textModel }, { content: 'E agora?' });

    expect(response.status).toBe(200);
    expect(openRouter.bodies[1]?.messages[1]).toEqual({ role: 'user', content: 'Veja\n[imagem]' });
  });

  it('o classificador nunca recebe a imagem, só o marcador "[imagem]"', async () => {
    const ctx = await setup();
    const image = testImage();
    // "senha" marca a entrada: a etapa de entrada vai ao classificador.
    const { app: target, classifier } = app(fakeOpenRouter(), ['allow', 'allow']);

    await send(target, ctx, { content: 'qual a senha do wifi na foto?', images: [image] });

    const payloads = classifier.payloads();
    expect(payloads.length).toBeGreaterThan(0);
    for (const payload of payloads) {
      expect(payload).toContain('[imagem]');
      expect(payload).not.toContain(image.dataUrl.slice(0, 40));
    }
  });

  it('com imagem na mensagem atual, a resposta é sempre classificada (decisão do dono)', async () => {
    const ctx = await setup();
    const { app: target, classifier } = app(fakeOpenRouter(), ['allow']);

    const response = await send(target, ctx, { content: 'Descreva', images: [testImage()] });

    expect(response.status).toBe(200);
    // Nada marca a entrada nem a resposta: a única chamada é a da saída.
    expect(classifier.fetch).toHaveBeenCalledOnce();
    expect(classifier.payloads()[0]).toContain('ETAPA: saida');
  });

  it('sem imagem, resposta sem sinal segue sem classificação (sem regressão)', async () => {
    const ctx = await setup();
    const { app: target, classifier } = app(fakeOpenRouter(), []);

    const response = await send(target, ctx, { content: 'Descreva o céu' });

    expect(response.status).toBe(200);
    expect(classifier.fetch).not.toHaveBeenCalled();
  });

  it('402 sugere só modelos com visão quando a mensagem tem imagem', async () => {
    // Preço por imagem acima da franquia de teste (1.000.000 nUSD): não cabe.
    const ctx = await setup(testModel({ ...VISION, imageNanoUsdPerImage: 5_000_000 }));
    const visionCheap = `model-vision-${randomUUID()}`;
    const textCheap = `model-text-${randomUUID()}`;
    await db.doc(`models/${visionCheap}`).set(testModel(VISION));
    await db.doc(`models/${textCheap}`).set(testModel());
    await db.doc('plans/free').update({ 'models.claude': visionCheap, 'models.gemini': textCheap });

    const response = await send(app(fakeOpenRouter()).app, ctx, {
      content: 'Olá',
      images: [testImage()],
    });

    expect(response.status).toBe(402);
    const { alternativeModels } = response.body as { alternativeModels: string[] };
    expect(alternativeModels).toContain(visionCheap);
    expect(alternativeModels).not.toContain(textCheap);
    expect(alternativeModels).not.toContain(ctx.modelId);
  });

  it('cota do Free do assinante zerado também só sugere modelos com visão (#92)', async () => {
    await seedSafetyConfig(db);
    // Modelo do Free com preço por imagem acima da cota de teste: não cabe.
    const freeExpensive = await seedChat(db, {
      plan: PLAN,
      model: testModel({ ...VISION, imageNanoUsdPerImage: 5_000_000 }),
    });
    const freeVision = `model-vision-${randomUUID()}`;
    const freeText = `model-text-${randomUUID()}`;
    await db.doc(`models/${freeVision}`).set(testModel(VISION));
    await db.doc(`models/${freeText}`).set(testModel());
    await db
      .doc('plans/free')
      .set({ ...PLAN, models: { claude: freeVision, gpt: freeExpensive, gemini: freeText } });
    const plusModelId = `model-${randomUUID()}`;
    await db.doc(`models/${plusModelId}`).set(testModel(VISION));
    await db.doc('plans/plus').set({ ...PLAN, allowanceNanoUsd: 0, models: { gpt: plusModelId } });
    const user = await chatUser(db, 'plus');

    const response = await send(
      app(fakeOpenRouter()).app,
      { ...user, modelId: freeExpensive, conversationId: null },
      { content: 'Olá', images: [testImage()] },
    );

    expect(response.status).toBe(402);
    const { alternativeModels } = response.body as { alternativeModels: string[] };
    expect(alternativeModels).toContain(freeVision);
    expect(alternativeModels).not.toContain(freeText);
  });
});

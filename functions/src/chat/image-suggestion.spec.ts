import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { estimateContextTokens, streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { IMAGE_INTENT_PROBES } from '@ai-chat/shared/image-intent-probes';
import { creditTopUp } from '../billing/credits';
import { GENERATOR_POLICY } from '../safety/policy';
import {
  BROWSER_UA,
  chatApp,
  chatUser,
  seedChat,
  seedImageModel,
  TEST_PLAN,
  testModel,
} from '../testing/chat';
import { testDb } from '../testing/firestore';
import { fakePng } from '../testing/generated-images';
import { contentChunk, imageResponse, sseResponse, usageChunk } from '../testing/openrouter';
import { fakeClassifier } from '../testing/safety';
import { testImageStore } from '../testing/storage';

/**
 * A detecção só sugere (#152): o pedido de imagem no texto não muda nada na
 * API. O envio de texto nunca chama a geração de imagem, qualquer que seja o
 * texto, e o cartão de desambiguação (rotas, mensagens e campos) saiu. A
 * OpenRouter e o classificador são simulados.
 */
const db = testDb();
const store = testImageStore();
/** Dia só deste arquivo; o relógio anda para não bater no limite por minuto. */
const START = new Date('2027-01-21T13:00:00Z').getTime();
const PLAN = { ...TEST_PLAN, contextTokens: 10_000 };
const POLICY_TOKENS = estimateContextTokens([GENERATOR_POLICY]);

interface Wire {
  messages?: { role: string; content: unknown }[];
}

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

/** OpenRouter simulada: texto em `/chat/completions`, imagem em `/images`. */
function fakeOpenRouter() {
  const calls: { url: string; body: Wire }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>((url, init) => {
    calls.push({ url: url as string, body: JSON.parse(init?.body as string) as Wire });
    if ((url as string).endsWith('/images')) {
      return Promise.resolve(imageResponse({ bytes: fakePng(), costUsd: 0.0013 }));
    }
    return Promise.resolve(
      sseResponse([contentChunk('Resposta.'), ...usageChunk((POLICY_TOKENS + 150) / 1e9)]),
    );
  });
  return { fetch, calls };
}

async function setup() {
  const textModelId = await seedChat(db, {
    plan: PLAN,
    model: testModel({ inputModalities: ['text', 'image'] }),
  });
  await db.doc('plans/plus').set({ ...PLAN, models: { gpt: textModelId } });
  const imageModelId = await seedImageModel(db);
  const user = await chatUser(db, 'plus');
  await creditTopUp(db, { uid: user.uid, eventId: `evt-${randomUUID()}`, micropoints: 50_000_000 });
  return { ...user, imageModelId, textModelId };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function app(ctx: Ctx, now: () => Date) {
  const openRouter = fakeOpenRouter();
  // O classificador pode rodar na entrada e na saída de cada envio.
  const classifier = fakeClassifier(Array.from({ length: 1000 }, () => 'allow' as const));
  const target = chatApp(db, {
    fetch: openRouter.fetch,
    safetyFetch: classifier.fetch,
    now,
    imageModelId: ctx.imageModelId,
    imageStore: store,
  });
  return { target, openRouter };
}

function post(target: Parameters<typeof request>[0], ctx: Ctx, path: string, body: object) {
  return request(target)
    .post(path)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send(body);
}

describe('enviar sem clicar na sugestão (#152)', () => {
  it('nenhuma sonda da Lupa gera ou cobra imagem pela rota de texto', async () => {
    const ctx = await setup();
    let clock = START;
    // 4 s por envio: 15 por minuto, abaixo do limite do Plus.
    const { target, openRouter } = app(ctx, () => new Date(clock));
    const failures: string[] = [];
    for (const prompt of IMAGE_INTENT_PROBES) {
      clock += 4000;
      const response = await post(target, ctx, '/messages', {
        requestId: randomUUID(),
        modelId: ctx.textModelId,
        content: prompt,
      });
      const events = parseEvents(response.text);
      const done = events.find((event) => event.type === 'done');
      if (response.status !== 200 || !done || 'image' in done) {
        failures.push(`${String(response.status)} ${prompt}`);
      }
    }
    expect(failures).toEqual([]);
    expect(openRouter.calls.filter((call) => call.url.endsWith('/images'))).toEqual([]);
    expect(openRouter.calls).toHaveLength(IMAGE_INTENT_PROBES.length);
    // Nada da cota de imagens nem anexo gerado.
    expect((await db.doc(`imageQuotas/${ctx.uid}`).get()).exists).toBe(false);
    const conversations = await db.collection('conversations').where('uid', '==', ctx.uid).get();
    expect(conversations.size).toBe(IMAGE_INTENT_PROBES.length);
    for (const conversation of conversations.docs) {
      const attachments = await conversation.ref.collection('attachments').get();
      expect(attachments.empty).toBe(true);
    }
  }, 120_000);
});

describe('cartão de desambiguação retirado (#152)', () => {
  it('as rotas antigas respondem 404', async () => {
    const ctx = await setup();
    const { target } = app(ctx, () => new Date(START));
    const conversation = db.collection('conversations').doc();
    await conversation.set({ uid: ctx.uid, title: 'Teste', messageCount: 0 });
    const body = { requestId: randomUUID(), prompt: 'foto de um pôr do sol' };

    expect((await post(target, ctx, '/image-intents', body)).status).toBe(404);
    expect(
      (await post(target, ctx, `/conversations/${conversation.id}/image-intents`, body)).status,
    ).toBe(404);
    // Nada foi gravado.
    expect((await conversation.collection('messages').get()).empty).toBe(true);
  });

  it('o envio e a geração recusam o intentId com 400', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx, () => new Date(START));
    const text = await post(target, ctx, '/messages', {
      requestId: randomUUID(),
      modelId: ctx.textModelId,
      content: 'foto de um pôr do sol',
      intentId: 'i1',
    });
    const image = await post(target, ctx, '/images', {
      requestId: randomUUID(),
      prompt: 'foto de um pôr do sol',
      intentId: 'i1',
    });
    expect([text.status, image.status]).toEqual([400, 400]);
    expect(openRouter.calls).toEqual([]);
  });

  it('resto de cartão gravado antes (kind e pendingIntentId) não quebra a conversa e fica fora do contexto', async () => {
    const ctx = await setup();
    const { target, openRouter } = app(ctx, () => new Date(START));
    const conversation = db.collection('conversations').doc();
    await conversation.set({
      uid: ctx.uid,
      title: 'Teste',
      messageCount: 1,
      pendingIntentId: 'card',
    });
    await conversation.collection('messages').doc('card').set({
      role: 'user',
      kind: 'image_intent',
      intent: 'pending',
      content: 'conteúdo do cartão antigo',
      status: 'complete',
      position: 0,
      modelId: ctx.textModelId,
    });

    const response = await post(target, ctx, `/conversations/${conversation.id}/messages`, {
      requestId: randomUUID(),
      modelId: ctx.textModelId,
      content: 'Explique a fotossíntese',
    });

    expect(response.status).toBe(200);
    expect(parseEvents(response.text).map((event) => event.type)).toContain('done');
    const sent = JSON.stringify(openRouter.calls.map((call) => call.body.messages));
    expect(sent).toContain('Explique a fotossíntese');
    expect(sent).not.toContain('conteúdo do cartão antigo');
  });
});

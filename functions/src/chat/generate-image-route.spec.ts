import { randomUUID } from 'node:crypto';
import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import request from 'supertest';
import {
  FREE_IMAGES_PER_DAY,
  streamEventSchema,
  type PlanId,
  type StreamEvent,
} from '@ai-chat/shared';
import { creditTopUp, readWallet } from '../billing/credits';
import * as costRecords from '../reports/cost-records';
import { conversationImagesPrefix, generatedImagePath } from '../storage/image-store';
import { dailyFreeRemaining } from './image-requests';
import {
  BROWSER_UA,
  chatApp,
  chatUser,
  seedChat,
  seedImageModel,
  TEST_PLAN,
  testImageModel,
} from '../testing/chat';
import { ledgerSum, testDb } from '../testing/firestore';
import { fakeJpeg, fakePng } from '../testing/generated-images';
import { contentChunk, imageResponse, sseResponse, usageChunk } from '../testing/openrouter';
import { fakeClassifier, type FakeVerdict } from '../testing/safety';
import { testImageStore } from '../testing/storage';

/**
 * Geração de imagem no chat (#126): `POST /images` (chat novo) e
 * `POST /conversations/:id/images`. A OpenRouter e o classificador são
 * simulados; a imagem vai para o emulador do Storage.
 */
const db = testDb();
const store = testImageStore();
const NOW = new Date('2026-12-20T15:00:00Z');
/** Custo real da imagem nos testes: US$ 0,0013 = 1,3 M de micropontos no fator 1000. */
const COST_USD = 0.0013;
const COST_MICROPOINTS = 1_300_000;

afterEach(() => {
  vi.restoreAllMocks();
});

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

function bodyOf(response: request.Response): { code?: string; message?: string } {
  return response.body as { code?: string; message?: string };
}

/** OpenRouter simulada: cada chamada à `/api/v1/images` devolve a próxima resposta. */
function fakeImages(...responses: (() => Response | Promise<Response>)[]) {
  const bodies: Record<string, unknown>[] = [];
  const urls: string[] = [];
  let next = 0;
  const fetch = vi.fn<typeof globalThis.fetch>((url, init) => {
    urls.push(url as string);
    bodies.push(JSON.parse(init?.body as string) as Record<string, unknown>);
    const respond = responses[next] ?? responses[responses.length - 1];
    next += 1;
    if (!respond) return Promise.reject(new Error('Sem resposta simulada.'));
    return Promise.resolve(respond());
  });
  return { fetch, bodies, urls };
}

const okImage =
  (bytes = fakePng()) =>
  () =>
    imageResponse({ bytes, costUsd: COST_USD });

async function setup(planId: PlanId = 'plus', { topUp = 0 }: { topUp?: number } = {}) {
  const textModelId = await seedChat(db, { plan: TEST_PLAN });
  await db.doc('plans/plus').set({ ...TEST_PLAN, models: { gpt: textModelId } });
  const imageModelId = await seedImageModel(db);
  const user = await chatUser(db, planId);
  if (topUp > 0) {
    await creditTopUp(db, { uid: user.uid, eventId: `evt-${randomUUID()}`, micropoints: topUp });
  }
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  return { ...user, imageModelId, textModelId, conversationId: conversation.id };
}

type Ctx = Awaited<ReturnType<typeof setup>>;

function app(
  ctx: Pick<Ctx, 'imageModelId'>,
  images: { fetch: typeof fetch },
  verdicts: readonly FakeVerdict[] = ['allow'],
  now: () => Date = () => NOW,
  imageTimeoutMs?: number,
) {
  const classifier = fakeClassifier(verdicts);
  return {
    app: chatApp(db, {
      fetch: images.fetch,
      safetyFetch: classifier.fetch,
      now,
      imageModelId: ctx.imageModelId,
      imageStore: store,
      ...(imageTimeoutMs === undefined ? {} : { imageTimeoutMs }),
    }),
    classifier,
  };
}

function generate(
  target: Parameters<typeof request>[0],
  ctx: Pick<Ctx, 'auth'> & { conversationId: string | null },
  prompt = 'Um gato laranja tomando sol na janela',
  requestId: string = randomUUID(),
) {
  const path =
    ctx.conversationId === null ? '/images' : `/conversations/${ctx.conversationId}/images`;
  return request(target)
    .post(path)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId, prompt });
}

async function messagesOf(conversationId: string) {
  const snapshot = await db
    .collection(`conversations/${conversationId}/messages`)
    .orderBy('position')
    .get();
  return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() }));
}

async function reservationOf(uid: string, requestId: string) {
  return (await db.doc(`reservations/${uid}_${requestId}`).get()).data();
}

/** O pedido na cota de imagens grátis do dia (`imageQuotas/{uid}.holds`, #151). */
async function freeHoldOf(uid: string, requestId: string) {
  const holds = (await db.doc(`imageQuotas/${uid}`).get()).get('holds') as
    Record<string, Record<string, unknown>> | undefined;
  return holds?.[requestId];
}

/** Imagens grátis que restam no dia, pela mesma leitura do catálogo. */
async function remainingOf(uid: string, now: Date = NOW) {
  return (await dailyFreeRemaining(db, uid, now)).remaining;
}

/** Grava `count` imagens grátis já entregues no dia (de São Paulo) `day`. */
async function seedUsedFree(uid: string, count: number, day = '2026-12-20') {
  const expiresAt = Timestamp.fromMillis(NOW.getTime() + 60_000);
  const holds = Object.fromEntries(
    Array.from({ length: count }, () => [
      randomUUID(),
      { status: 'used', expiresAt, planId: 'free' },
    ]),
  );
  await db.doc(`imageQuotas/${uid}`).set({ day, holds });
}

/** Veredictos `allow` do classificador para `count` pedidos. */
const allow = (count: number): FakeVerdict[] => Array.from({ length: count }, () => 'allow');

describe('POST /conversations/:id/images (Plus e Pro, #126)', () => {
  it('gera, grava no Storage como anexo da resposta e acerta o custo real', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const images = fakeImages(okImage());
    const requestId = randomUUID();

    const response = await generate(app(ctx, images).app, ctx, undefined, requestId);

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    const events = parseEvents(response.text);
    expect(events.map((e) => e.type)).toEqual(['start', 'done']);
    const done = events[1];
    expect(done?.type === 'done' && done.image?.dailyFree).toBe(false);
    const attachmentId = done?.type === 'done' ? (done.image?.attachmentId ?? '') : '';

    // Só a descrição vai ao modelo, quadrada, 1K, com ZDR.
    expect(images.urls).toEqual(['https://openrouter.ai/api/v1/images']);
    expect(images.bodies[0]).toEqual({
      model: 'google/gemini-3.1-flash-lite-image',
      prompt: 'Um gato laranja tomando sol na janela',
      n: 1,
      resolution: '1K',
      aspect_ratio: '1:1',
      response_format: 'b64_json',
      provider: { zdr: true, data_collection: 'deny' },
    });

    const [user, assistant] = await messagesOf(ctx.conversationId);
    expect(user).toMatchObject({ role: 'user', content: 'Um gato laranja tomando sol na janela' });
    expect(assistant).toMatchObject({
      role: 'assistant',
      content: '',
      status: 'complete',
      attachments: [
        { id: attachmentId, mimeType: 'image/png', width: 1024, height: 1024, source: 'generated' },
      ],
    });
    const stored = await store.read(generatedImagePath(ctx.uid, ctx.conversationId, attachmentId));
    expect(stored?.bytes.equals(fakePng())).toBe(true);

    expect(await reservationOf(ctx.uid, requestId)).toMatchObject({ status: 'settled' });
    const usage = await db.doc(`users/${ctx.uid}/ledger/${requestId}_usage`).get();
    expect(usage.get('amountMicropoints')).toBe(-COST_MICROPOINTS);
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('reserva só a descrição atual mais 2.048 tokens de imagem, sem o contexto do plano', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    let held = 0;
    const images = fakeImages(async () => {
      held = (await readWallet(db, ctx.uid)).heldMicropoints;
      return okImage()();
    });
    const prompt = 'x'.repeat(300);

    await generate(app(ctx, images).app, ctx, prompt);

    // (300 / 3 + 4) tokens × 1 nUSD + 2.048 × 1.000 nUSD, no fator 1000.
    expect(held).toBe(104 + 2_048_000);
  });

  it('não tem limite por conversa nos planos pagos', async () => {
    const ctx = await setup('plus', { topUp: 10_000_000 });
    const images = fakeImages(okImage(), okImage());
    const target = app(ctx, images, ['allow', 'allow']).app;

    expect((await generate(target, ctx)).status).toBe(200);
    const second = await generate(target, ctx);

    expect(second.status, JSON.stringify(second.body)).toBe(200);
    expect(parseEvents(second.text).map((e) => e.type)).toEqual(['start', 'done']);
  });

  it('saldo que não cobre o pior caso: 402 antes de gerar, sem gravar mensagem', async () => {
    const ctx = await setup('plus');
    await db.doc('plans/plus').update({ allowanceNanoUsd: 0 });
    const images = fakeImages(okImage());

    const response = await generate(app(ctx, images).app, ctx);

    expect(response.status).toBe(402);
    expect(bodyOf(response)).toMatchObject({
      code: 'INSUFFICIENT_BALANCE',
      message: 'Saldo insuficiente para gerar uma imagem. Recarregue para gerar.',
    });
    expect(images.fetch).not.toHaveBeenCalled();
    expect(await messagesOf(ctx.conversationId)).toEqual([]);
  });
});

describe('guardrails e estorno (#126)', () => {
  it('classifica sempre a descrição; recusa é 422 antes de reservar ou gerar', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const images = fakeImages(okImage());
    const { app: target, classifier } = app(ctx, images, ['block:sexual_content']);

    const response = await generate(target, ctx, 'Um gato');

    expect(response.status).toBe(422);
    expect(bodyOf(response).code).toBe('REQUEST_REFUSED');
    expect(classifier.fetch).toHaveBeenCalledOnce();
    expect(images.fetch).not.toHaveBeenCalled();
    expect(await messagesOf(ctx.conversationId)).toEqual([]);
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it.each([
    ['o provedor bloqueia (403)', () => new Response('{}', { status: 403 })],
    ['a resposta vem sem imagem', () => imageResponse({ data: [], costUsd: COST_USD })],
    ['a imagem vem fora do formato', () => imageResponse({ bytes: Buffer.from('GIF89a......') })],
    [
      'o media_type não bate com os bytes',
      () => imageResponse({ bytes: fakeJpeg(), mediaType: 'image/png' }),
    ],
  ])('quando %s: erro no SSE e nada cobrado', async (_name, respond) => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const requestId = randomUUID();

    const response = await generate(app(ctx, fakeImages(respond)).app, ctx, undefined, requestId);

    const events = parseEvents(response.text);
    expect(events.map((e) => e.type)).toEqual(['start', 'error']);
    expect(events[1]).toMatchObject({
      code: 'IMAGE_NOT_GENERATED',
      message:
        'Não foi possível gerar esta imagem. Tente descrever de outro jeito. Nada foi cobrado.',
    });
    // Franquia mensal do plano (1 M) e recarga intactas.
    const after = await readWallet(db, ctx.uid);
    expect(after.heldMicropoints).toBe(0);
    expect(after.topupMicropoints).toBe(5_000_000);
    expect(after.franchiseMicropoints).toBe(1_000_000);
    expect(await ledgerSum(db, ctx.uid)).toBe(6_000_000);
    const [, assistant] = await messagesOf(ctx.conversationId);
    expect(assistant).toMatchObject({ role: 'assistant', status: 'error' });
    expect(assistant).not.toHaveProperty('attachments');
  });

  it('sem custo na resposta e sem imagem: pendente com estorno na reconciliação', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const requestId = randomUUID();

    await generate(
      app(
        ctx,
        fakeImages(() => imageResponse({ data: [], usage: false, generationId: 'g-1' })),
      ).app,
      ctx,
      undefined,
      requestId,
    );

    expect(await reservationOf(ctx.uid, requestId)).toMatchObject({
      status: 'pending_cost',
      generationId: 'g-1',
      refundOnSettle: true,
    });
  });

  it('imagem entregue sem custo nem geração: libera a reserva e avisa no log', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const requestId = randomUUID();

    const response = await generate(
      app(
        ctx,
        fakeImages(() => imageResponse({ bytes: fakePng(), usage: false, generationId: null })),
      ).app,
      ctx,
      undefined,
      requestId,
    );

    expect(parseEvents(response.text).at(-1)).toMatchObject({ type: 'done' });
    expect(await reservationOf(ctx.uid, requestId)).toMatchObject({ status: 'released' });
    expect(logger.warn).toHaveBeenCalledWith('chat.released_without_generation', { requestId });
  });

  it('falha sem imagem, sem custo nem geração: libera sem o aviso (nada foi entregue)', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });

    await generate(
      app(
        ctx,
        fakeImages(() => new Response('{}', { status: 500 })),
      ).app,
      ctx,
    );

    expect(logger.warn).not.toHaveBeenCalledWith(
      'chat.released_without_generation',
      expect.anything(),
    );
  });

  it('a imagem gerada não passa pelo classificador de texto (não há texto de saída)', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const { app: target, classifier } = app(ctx, fakeImages(okImage()), ['allow']);

    await generate(target, ctx);

    expect(classifier.fetch).toHaveBeenCalledOnce();
  });
});

describe('plano Free: 5 imagens grátis por dia, sem limite por conversa (#151)', () => {
  it('a primeira do dia é grátis: não reserva nem debita, e marca a cota do dia', async () => {
    const ctx = await setup('free');
    const requestId = randomUUID();

    const response = await generate(app(ctx, fakeImages(okImage())).app, ctx, undefined, requestId);

    const done = parseEvents(response.text).at(-1);
    expect(done).toMatchObject({ type: 'done', image: { dailyFree: true } });
    // A franquia diária do texto (1 M no plano de teste) fica intacta.
    const after = await readWallet(db, ctx.uid);
    expect(after.franchiseMicropoints).toBe(1_000_000);
    expect(after.heldMicropoints).toBe(0);
    expect(await ledgerSum(db, ctx.uid)).toBe(1_000_000);
    expect((await db.doc(`imageQuotas/${ctx.uid}`).get()).get('day')).toBe('2026-12-20');
    expect(await freeHoldOf(ctx.uid, requestId)).toMatchObject({
      status: 'used',
      costNanoUsd: COST_USD * 1e9,
    });
    expect(await remainingOf(ctx.uid)).toBe(4);
  });

  it('5 grátis na mesma conversa, sem trava por conversa; a 6ª sem saldo: 402', async () => {
    const ctx = await setup('free');
    const images = fakeImages(okImage());
    const target = app(ctx, images, allow(6)).app;

    for (let i = 0; i < FREE_IMAGES_PER_DAY; i += 1) {
      const response = await generate(target, ctx);
      expect(parseEvents(response.text).at(-1)).toMatchObject({ image: { dailyFree: true } });
    }
    expect(await remainingOf(ctx.uid)).toBe(0);

    const sixth = await generate(target, ctx);
    expect(sixth.status).toBe(402);
    expect(bodyOf(sixth).code).toBe('INSUFFICIENT_BALANCE');
    expect(images.fetch).toHaveBeenCalledTimes(5);
    expect(await ledgerSum(db, ctx.uid)).toBe(1_000_000);
  }, 30_000);

  it('a 6ª do dia, na mesma conversa e com recarga: cobra o custo real', async () => {
    const ctx = await setup('free', { topUp: 10_000_000 });
    await seedUsedFree(ctx.uid, FREE_IMAGES_PER_DAY);
    const target = app(ctx, fakeImages(okImage())).app;
    const requestId = randomUUID();

    const sixth = await generate(target, ctx, undefined, requestId);

    expect(parseEvents(sixth.text).at(-1)).toMatchObject({
      type: 'done',
      image: { dailyFree: false },
    });
    expect(await reservationOf(ctx.uid, requestId)).toMatchObject({ status: 'settled' });
    expect(await freeHoldOf(ctx.uid, requestId)).toBeUndefined();
  });

  it('com 4 usadas, a 5ª ainda é grátis', async () => {
    const ctx = await setup('free');
    await seedUsedFree(ctx.uid, 4);

    const fifth = await generate(app(ctx, fakeImages(okImage())).app, ctx);

    expect(parseEvents(fifth.text).at(-1)).toMatchObject({ image: { dailyFree: true } });
    expect(await remainingOf(ctx.uid)).toBe(0);
  });

  it('as 5 grátis renovam à meia-noite de São Paulo', async () => {
    const ctx = await setup('free');
    let now = new Date('2026-12-20T02:59:00Z'); // 23:59 do dia 19 em São Paulo
    await seedUsedFree(ctx.uid, FREE_IMAGES_PER_DAY, '2026-12-19');
    const target = app(ctx, fakeImages(okImage()), allow(2), () => now).app;
    const late = await generate(target, ctx);
    expect(bodyOf(late).code).toBe('INSUFFICIENT_BALANCE');

    now = new Date('2026-12-20T03:01:00Z'); // 00:01 do dia 20
    const next = await generate(target, ctx);

    expect(parseEvents(next.text).at(-1)).toMatchObject({ image: { dailyFree: true } });
    expect(await remainingOf(ctx.uid, now)).toBe(4);
  });

  it('registro antigo (#126, uma grátis só) usada hoje conta como 1 das 5', async () => {
    const ctx = await setup('free');
    await db.doc(`imageQuotas/${ctx.uid}`).set({
      requestId: randomUUID(),
      status: 'used',
      day: '2026-12-20',
      planId: 'free',
      expiresAt: Timestamp.fromMillis(NOW.getTime() + 60_000),
    });

    expect(await remainingOf(ctx.uid)).toBe(4);
    const response = await generate(app(ctx, fakeImages(okImage())).app, ctx);
    expect(parseEvents(response.text).at(-1)).toMatchObject({ image: { dailyFree: true } });
    expect(await remainingOf(ctx.uid)).toBe(3);
  });

  it('falha sem imagem não consome a cota do dia', async () => {
    const ctx = await setup('free');
    const images = fakeImages(() => new Response('{}', { status: 403 }), okImage());
    const target = app(ctx, images, allow(2)).app;
    const requestId = randomUUID();

    const failed = await generate(target, ctx, undefined, requestId);
    expect(parseEvents(failed.text).at(-1)).toMatchObject({ code: 'IMAGE_NOT_GENERATED' });
    expect(await freeHoldOf(ctx.uid, requestId)).toMatchObject({ status: 'released' });
    expect(await remainingOf(ctx.uid)).toBe(5);

    const retry = await generate(target, ctx);
    expect(parseEvents(retry.text).at(-1)).toMatchObject({ image: { dailyFree: true } });
  });

  describe('reenvio do mesmo requestId na grátis do dia: 409, sem gerar nem cobrar', () => {
    it('concluído: REQUEST_ALREADY_PROCESSED, mesmo com recarga', async () => {
      const ctx = await setup('free', { topUp: 10_000_000 });
      const images = fakeImages(okImage(), okImage());
      const target = app(ctx, images, ['allow', 'allow']).app;
      const requestId = randomUUID();
      const first = await generate(target, ctx, undefined, requestId);
      expect(parseEvents(first.text).at(-1)).toMatchObject({ image: { dailyFree: true } });
      const before = await readWallet(db, ctx.uid);

      const second = await generate(target, ctx, undefined, requestId);

      expect(second.status).toBe(409);
      expect(bodyOf(second).code).toBe('REQUEST_ALREADY_PROCESSED');
      expect(images.fetch).toHaveBeenCalledOnce();
      expect(await reservationOf(ctx.uid, requestId)).toBeUndefined();
      expect(await readWallet(db, ctx.uid)).toEqual(before);
      expect(await ledgerSum(db, ctx.uid)).toBe(11_000_000);
    });

    it('num chat novo, também sem conversa: REQUEST_ALREADY_PROCESSED', async () => {
      const ctx = await setup('free', { topUp: 10_000_000 });
      const images = fakeImages(okImage(), okImage());
      const target = app(ctx, images, ['allow', 'allow']).app;
      const fresh = { ...ctx, conversationId: null };
      const requestId = randomUUID();
      await generate(target, fresh, undefined, requestId);

      const second = await generate(target, fresh, undefined, requestId);

      expect(second.status).toBe(409);
      expect(bodyOf(second).code).toBe('REQUEST_ALREADY_PROCESSED');
      expect(images.fetch).toHaveBeenCalledOnce();
      expect(await ledgerSum(db, ctx.uid)).toBe(11_000_000);
    });

    it('ainda gerando: REQUEST_IN_PROGRESS', async () => {
      const ctx = await setup('free', { topUp: 10_000_000 });
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const images = fakeImages(async () => {
        await gate;
        return okImage()();
      });
      const target = app(ctx, images, ['allow', 'allow']).app;
      const requestId = randomUUID();
      const first = generate(target, ctx, undefined, requestId).then((r) => r);
      await vi.waitFor(() => {
        expect(images.fetch).toHaveBeenCalledOnce();
      });

      const second = await generate(target, ctx, undefined, requestId);
      release();
      await first;

      expect(second.status).toBe(409);
      expect(bodyOf(second).code).toBe('REQUEST_IN_PROGRESS');
      expect(images.fetch).toHaveBeenCalledOnce();
      expect(await reservationOf(ctx.uid, requestId)).toBeUndefined();
    });

    it('falhou sem imagem: REQUEST_ALREADY_PROCESSED, e outro requestId segue grátis', async () => {
      const ctx = await setup('free', { topUp: 10_000_000 });
      const images = fakeImages(() => new Response('{}', { status: 403 }), okImage());
      const target = app(ctx, images, allow(3)).app;
      const requestId = randomUUID();
      await generate(target, ctx, undefined, requestId);

      const replay = await generate(target, ctx, undefined, requestId);
      expect(replay.status).toBe(409);
      expect(bodyOf(replay).code).toBe('REQUEST_ALREADY_PROCESSED');
      expect(images.fetch).toHaveBeenCalledOnce();

      const retry = await generate(target, ctx);
      expect(parseEvents(retry.text).at(-1)).toMatchObject({ image: { dailyFree: true } });
    });

    it('simultâneos com o mesmo requestId: só um gera, o outro recebe 409', async () => {
      const ctx = await setup('free', { topUp: 10_000_000 });
      const images = fakeImages(okImage(), okImage());
      const target = app(ctx, images, ['allow', 'allow']).app;
      const fresh = { ...ctx, conversationId: null };
      const requestId = randomUUID();

      const [a, b] = await Promise.all([
        generate(target, fresh, undefined, requestId),
        generate(target, fresh, undefined, requestId),
      ]);

      const statuses = [a, b].map((r) => (r.status === 200 ? 'ok' : r.status));
      expect(statuses.sort()).toEqual([409, 'ok']);
      expect(images.fetch).toHaveBeenCalledOnce();
      expect(await ledgerSum(db, ctx.uid)).toBe(11_000_000);
    }, 30_000);
  });

  it('dois envios simultâneos na mesma conversa: os dois saem grátis', async () => {
    const ctx = await setup('free');
    const images = fakeImages(okImage());
    const target = app(ctx, images, allow(2)).app;

    const [a, b] = await Promise.all([generate(target, ctx), generate(target, ctx)]);

    for (const response of [a, b]) {
      expect(parseEvents(response.text).at(-1)).toMatchObject({ image: { dailyFree: true } });
    }
    expect(await remainingOf(ctx.uid)).toBe(3);
  }, 30_000);

  it('com 4 usadas, dois chats novos simultâneos: só um usa a última grátis (#150)', async () => {
    const ctx = await setup('free');
    await seedUsedFree(ctx.uid, 4);
    const images = fakeImages(okImage());
    const target = app(ctx, images, allow(2)).app;
    const fresh = { ...ctx, conversationId: null };

    const [a, b] = await Promise.all([generate(target, fresh), generate(target, fresh)]);

    const statuses = [a, b].map((r) => (r.status === 200 ? 'ok' : bodyOf(r).code));
    expect(statuses.sort()).toEqual(['INSUFFICIENT_BALANCE', 'ok']);
    expect(images.fetch).toHaveBeenCalledOnce();
    expect(await remainingOf(ctx.uid)).toBe(0);
  }, 30_000);

  it('cinco pedidos simultâneos com 2 grátis restantes: nunca passa de 5 no dia (#150)', async () => {
    const ctx = await setup('free');
    await seedUsedFree(ctx.uid, 3);
    const images = fakeImages(okImage());
    const target = app(ctx, images, allow(5)).app;
    const fresh = { ...ctx, conversationId: null };

    const responses = await Promise.all(Array.from({ length: 5 }, () => generate(target, fresh)));

    const free = responses.filter((r) =>
      parseEvents(r.text).some((e) => e.type === 'done' && e.image?.dailyFree === true),
    );
    expect(free).toHaveLength(2);
    expect(await remainingOf(ctx.uid)).toBe(0);
  }, 30_000);
});

describe('registro de custo por imagem (#135)', () => {
  const recorded = async (now: Date) =>
    (await db.collection('imageCosts').where('createdAt', '==', now).get()).docs.map((doc) => ({
      planId: doc.get('planId') as unknown,
      paidBy: doc.get('paidBy') as unknown,
      costNanoUsd: doc.get('costNanoUsd') as unknown,
      reconcilable: doc.get('reconcilable') as unknown,
    }));
  /** Instante próprio de cada teste, para achar só os registros dele. */
  const instant = (seconds: number) => new Date(NOW.getTime() + 86_400_000 * 40 + seconds * 1000);

  it('grátis do dia: custo do produto, no plano Free', async () => {
    const now = instant(1);
    const ctx = await setup('free');
    const { app: server } = app(ctx, fakeImages(okImage()), ['allow'], () => now);
    await generate(server, ctx);
    expect(await recorded(now)).toEqual([
      { planId: 'free', paidBy: 'product', costNanoUsd: 1_300_000, reconcilable: true },
    ]);
  });

  it('paga: marcada como do usuário, porque o custo já está no ledger', async () => {
    const now = instant(2);
    const ctx = await setup('plus', { topUp: 100_000_000 });
    const { app: server } = app(ctx, fakeImages(okImage()), ['allow'], () => now);
    await generate(server, ctx);
    expect(await recorded(now)).toEqual([
      { planId: 'plus', paidBy: 'user', costNanoUsd: 1_300_000, reconcilable: true },
    ]);
  });

  it('grátis cobrada pela OpenRouter e não entregue também conta', async () => {
    const now = instant(3);
    const ctx = await setup('free');
    vi.spyOn(store, 'save').mockRejectedValueOnce(new Error('storage'));
    const { app: server } = app(ctx, fakeImages(okImage()), ['allow'], () => now);
    await generate(server, ctx);
    expect(await recorded(now)).toHaveLength(1);
  });

  it('falha ao gravar o registro não impede a entrega e fica no log', async () => {
    const now = instant(4);
    const ctx = await setup('free');
    vi.spyOn(costRecords, 'recordImageCost').mockRejectedValueOnce(new Error('firestore'));
    const { app: server } = app(ctx, fakeImages(okImage()), ['allow'], () => now);
    const response = await generate(server, ctx);
    expect(parseEvents(response.text).at(-1)).toMatchObject({ type: 'done' });
    expect(logger.error).toHaveBeenCalledWith(
      'chat.image_cost_not_recorded',
      expect.objectContaining({ errorName: 'Error' }),
    );
  });

  it('falha sem imagem nem custo não gera registro', async () => {
    const now = instant(5);
    const ctx = await setup('free');
    const failing = fakeImages(() => new Response('{}', { status: 500 }));
    const { app: server } = app(ctx, failing, ['allow'], () => now);
    await generate(server, ctx);
    expect(await recorded(now)).toEqual([]);
  });
});

describe('Parar e desconexão (#126)', () => {
  it('desconexão depois do start: o servidor conclui, grava a imagem e cobra', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const images = fakeImages(async () => {
      await gate;
      return okImage()();
    });
    const requestId = randomUUID();
    const target = app(ctx, images).app;
    const server = target.listen(0);
    const { port } = server.address() as { port: number };
    const controller = new AbortController();
    try {
      const response = await fetch(
        `http://127.0.0.1:${String(port)}/conversations/${ctx.conversationId}/images`,
        {
          method: 'POST',
          headers: {
            Authorization: ctx.auth,
            'User-Agent': BROWSER_UA,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ requestId, prompt: 'Um gato' }),
          signal: controller.signal,
        },
      );
      const reader = response.body?.getReader();
      const first = await reader?.read();
      expect(new TextDecoder().decode(first?.value)).toContain('"type":"start"');
      controller.abort();
      release();
      await vi.waitFor(
        async () => {
          expect(await reservationOf(ctx.uid, requestId)).toMatchObject({ status: 'settled' });
        },
        { timeout: 5_000 },
      );
      await vi.waitFor(async () => {
        const [, assistant] = await messagesOf(ctx.conversationId);
        expect(assistant).toMatchObject({ status: 'complete' });
      });
      expect(images.fetch.mock.calls[0]?.[1]?.signal?.aborted).toBe(false);
    } finally {
      server.close();
    }
  });

  it('desconexão depois do start: o heartbeat para na hora, sem esperar a geração', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const setSpy = vi.spyOn(globalThis, 'setInterval');
    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const images = fakeImages(async () => {
      await gate;
      return okImage()();
    });
    const requestId = randomUUID();
    const server = app(ctx, images).app.listen(0);
    const { port } = server.address() as { port: number };
    const controller = new AbortController();
    try {
      const response = await fetch(
        `http://127.0.0.1:${String(port)}/conversations/${ctx.conversationId}/images`,
        {
          method: 'POST',
          headers: {
            Authorization: ctx.auth,
            'User-Agent': BROWSER_UA,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ requestId, prompt: 'Um gato' }),
          signal: controller.signal,
        },
      );
      await response.body?.getReader().read();
      const index = setSpy.mock.calls.findIndex(([, ms]) => ms === 15_000);
      const heartbeat = setSpy.mock.results[index]?.value as unknown;
      expect(heartbeat, 'heartbeat criado depois do start').toBeDefined();

      controller.abort();

      // Ainda gerando (o gate segura a OpenRouter): o timer já foi limpo.
      await vi.waitFor(() => {
        expect(clearSpy).toHaveBeenCalledWith(heartbeat);
      });
      release();
      await vi.waitFor(
        async () => {
          expect(await reservationOf(ctx.uid, requestId)).toMatchObject({ status: 'settled' });
        },
        { timeout: 5_000 },
      );
    } finally {
      release();
      server.close();
    }
  });

  it('sem modelo de imagem configurado: 503 IMAGE_GENERATION_UNAVAILABLE', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    await db.doc(`models/${ctx.imageModelId}`).set(testImageModel({ outputModalities: ['text'] }));

    const response = await generate(app(ctx, fakeImages(okImage())).app, ctx);

    expect(response.status).toBe(503);
    expect(bodyOf(response).code).toBe('IMAGE_GENERATION_UNAVAILABLE');
  });
});

describe('POST /images: chat novo (#126)', () => {
  it('a conversa nasce com a descrição como título e a imagem fica sob ela', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });

    const response = await generate(app(ctx, fakeImages(okImage())).app, {
      ...ctx,
      conversationId: null,
    });

    const [start, done] = parseEvents(response.text);
    const conversationId = start?.type === 'start' ? start.conversationId : '';
    expect((await db.doc(`conversations/${conversationId}`).get()).data()).toMatchObject({
      uid: ctx.uid,
      title: 'Um gato laranja tomando sol na janela',
    });
    const attachmentId = done?.type === 'done' ? (done.image?.attachmentId ?? '') : '';
    expect(
      await store.read(generatedImagePath(ctx.uid, conversationId, attachmentId)),
    ).not.toBeNull();
  });

  it('descrição vazia, longa demais ou com imagem anexada: 400', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const target = app(ctx, fakeImages(okImage())).app;
    for (const body of [
      { requestId: randomUUID(), prompt: '  ' },
      { requestId: randomUUID(), prompt: 'x'.repeat(4001) },
      { requestId: randomUUID(), prompt: 'x', images: [] },
    ]) {
      const response = await request(target)
        .post('/images')
        .set('Authorization', ctx.auth)
        .set('User-Agent', BROWSER_UA)
        .send(body);
      expect(response.status).toBe(400);
    }
  });
});

describe('falhas da OpenRouter depois do start (#126)', () => {
  /** OpenRouter que só responde quando o prazo da geração aborta a chamada. */
  function hanging() {
    return vi.fn<typeof globalThis.fetch>(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('Abortado.', 'AbortError'));
          });
        }),
    );
  }

  it('timeout no plano pago: erro IMAGE_GENERATION_TIMEOUT, nada retido nem cobrado', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const fetch = hanging();
    const requestId = randomUUID();

    const response = await generate(
      app(ctx, { fetch }, ['allow'], () => NOW, 50).app,
      ctx,
      undefined,
      requestId,
    );

    expect(parseEvents(response.text).at(-1)).toMatchObject({
      type: 'error',
      code: 'IMAGE_GENERATION_TIMEOUT',
    });
    expect(fetch).toHaveBeenCalledOnce();
    const wallet = await readWallet(db, ctx.uid);
    expect(wallet.heldMicropoints).toBe(0);
    expect(await ledgerSum(db, ctx.uid)).toBe(6_000_000);
    expect(await reservationOf(ctx.uid, requestId)).toMatchObject({ status: 'released' });
  });

  it('timeout no Free: a grátis do dia volta', async () => {
    const ctx = await setup('free');
    const requestId = randomUUID();
    const response = await generate(
      app(ctx, { fetch: hanging() }, ['allow'], () => NOW, 50).app,
      ctx,
      undefined,
      requestId,
    );

    expect(parseEvents(response.text).at(-1)).toMatchObject({
      type: 'error',
      code: 'IMAGE_GENERATION_TIMEOUT',
    });
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
    expect(await freeHoldOf(ctx.uid, requestId)).toMatchObject({ status: 'released' });
    expect(await remainingOf(ctx.uid)).toBe(5);

    // A cota segue livre: outro pedido gera grátis na mesma conversa.
    const retry = await generate(app(ctx, fakeImages(okImage())).app, ctx);
    expect(parseEvents(retry.text).at(-1)).toMatchObject({ image: { dailyFree: true } });
  });

  it('402 da OpenRouter (conta da plataforma sem crédito): SERVICE_UNAVAILABLE, sem cobrar', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const images = fakeImages(
      () => new Response('{"error":{"message":"Insufficient credits"}}', { status: 402 }),
    );
    const requestId = randomUUID();

    const response = await generate(app(ctx, images).app, ctx, undefined, requestId);

    expect(response.status).toBe(200);
    const last = parseEvents(response.text).at(-1);
    expect(last).toMatchObject({ type: 'error', code: 'SERVICE_UNAVAILABLE' });
    expect(JSON.stringify(last)).not.toContain('Insufficient credits');
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
    expect(await ledgerSum(db, ctx.uid)).toBe(6_000_000);
    expect(await reservationOf(ctx.uid, requestId)).toMatchObject({ status: 'released' });
  });

  const spendLimit = () =>
    new Response(
      JSON.stringify({
        error: { code: 403, metadata: { limit_source: 'openrouter_workspace_budget' } },
      }),
      { status: 403 },
    );

  it('403 por limite de gasto: SERVICE_UNAVAILABLE, reserva liberada, sem cobrar (#11)', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const requestId = randomUUID();

    const response = await generate(
      app(ctx, fakeImages(spendLimit)).app,
      ctx,
      undefined,
      requestId,
    );

    expect(parseEvents(response.text).at(-1)).toMatchObject({
      type: 'error',
      code: 'SERVICE_UNAVAILABLE',
    });
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
    expect(await ledgerSum(db, ctx.uid)).toBe(6_000_000);
    expect(await reservationOf(ctx.uid, requestId)).toMatchObject({ status: 'released' });
  });

  it('403 por limite de gasto no Free: a grátis do dia volta (#11)', async () => {
    const ctx = await setup('free');

    const response = await generate(app(ctx, fakeImages(spendLimit)).app, ctx);

    expect(parseEvents(response.text).at(-1)).toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(await remainingOf(ctx.uid)).toBe(5);
  });

  describe.each([
    ['POST /images', true],
    ['POST /conversations/:id/images', false],
  ])('402 de orçamento em voo em %s (#131)', (_route, newChat) => {
    const inFlight = () =>
      new Response(
        JSON.stringify({
          error: { code: 402, metadata: { limit_source: 'openrouter_in_flight_budget' } },
        }),
        { status: 402 },
      );

    /** Gera com a recusa em voo e confere o evento e os logs, iguais nos dois planos. */
    async function refuse(ctx: Ctx) {
      const requestId = randomUUID();
      const target = { auth: ctx.auth, conversationId: newChat ? null : ctx.conversationId };
      const response = await generate(
        app(ctx, fakeImages(inFlight)).app,
        target,
        undefined,
        requestId,
      );

      const events = parseEvents(response.text);
      expect(events.at(-1)).toMatchObject({ type: 'error', code: 'SERVICE_BUSY' });
      expect(logger.warn).toHaveBeenCalledWith('openrouter.in_flight_budget', {
        requestId,
        status: 402,
      });
      expect(logger.error).not.toHaveBeenCalledWith('openrouter.out_of_credits');
      const start = events[0];
      return { requestId, conversationId: start?.type === 'start' ? start.conversationId : '' };
    }

    it('pago: SERVICE_BUSY, sem alarme de saldo, reserva liberada e nada cobrado', async () => {
      const ctx = await setup('plus', { topUp: 5_000_000 });

      const { requestId } = await refuse(ctx);

      expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
      expect(await ledgerSum(db, ctx.uid)).toBe(6_000_000);
      expect(await reservationOf(ctx.uid, requestId)).toMatchObject({ status: 'released' });
    });

    it('Free: SERVICE_BUSY, e a grátis do dia volta', async () => {
      const ctx = await setup('free');

      const { requestId, conversationId } = await refuse(ctx);

      expect(await freeHoldOf(ctx.uid, requestId)).toMatchObject({ status: 'released' });
      expect(await remainingOf(ctx.uid)).toBe(5);
      const conversation = await db.doc(`conversations/${conversationId}`).get();
      expect(conversation.exists).toBe(true);
    });
  });
});

describe('GET /conversations/:id/images/:aid (#126)', () => {
  async function generated(ctx: Ctx) {
    const response = await generate(app(ctx, fakeImages(okImage())).app, ctx);
    const done = parseEvents(response.text).at(-1);
    return done?.type === 'done' ? (done.image?.attachmentId ?? '') : '';
  }

  it.each([
    ['..', '..'],
    ['%2E%2E', '..'],
    ['a%2Fb', 'a/b'],
    ['..%2F..%2Foutro', '../../outro'],
  ])('aid %s (%s): 400 INVALID_REQUEST antes do Storage', async (aid) => {
    const ctx = await setup('plus');
    const read = vi.spyOn(store, 'read');

    const response = await request(app(ctx, fakeImages()).app)
      .get(`/conversations/${ctx.conversationId}/images/${aid}`)
      .set('Authorization', ctx.auth)
      .set('User-Agent', BROWSER_UA);

    expect(response.status).toBe(400);
    expect(bodyOf(response).code).toBe('INVALID_REQUEST');
    expect(read).not.toHaveBeenCalled();
  });

  it('id da conversa com %2F: 400 INVALID_REQUEST antes do Storage', async () => {
    const ctx = await setup('plus');
    const read = vi.spyOn(store, 'read');

    const response = await request(app(ctx, fakeImages()).app)
      .get(`/conversations/${ctx.conversationId}%2F..%2Foutra/images/g1`)
      .set('Authorization', ctx.auth)
      .set('User-Agent', BROWSER_UA);

    expect(response.status).toBe(400);
    expect(bodyOf(response).code).toBe('INVALID_REQUEST');
    expect(read).not.toHaveBeenCalled();
  });

  it('devolve os bytes ao dono, com o tipo e o nome do download', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const attachmentId = await generated(ctx);

    const response = await request(app(ctx, fakeImages()).app)
      .get(`/conversations/${ctx.conversationId}/images/${attachmentId}`)
      .set('Authorization', ctx.auth)
      .set('User-Agent', BROWSER_UA)
      .buffer(true)
      .parse((res, callback) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          callback(null, Buffer.concat(chunks));
        });
      });

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['content-disposition']).toMatch(
      /^attachment; filename="javi-chat-imagem-\d{8}-\d{4}\.png"$/,
    );
    expect(response.headers['cache-control']).toBe('private, no-store');
    expect((response.body as Buffer).equals(fakePng())).toBe(true);
  });

  it('conversa de outro usuário ou imagem inexistente: 404', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const attachmentId = await generated(ctx);
    const other = await chatUser(db, 'plus');
    const target = app(ctx, fakeImages()).app;

    const foreign = await request(target)
      .get(`/conversations/${ctx.conversationId}/images/${attachmentId}`)
      .set('Authorization', other.auth)
      .set('User-Agent', BROWSER_UA);
    const missing = await request(target)
      .get(`/conversations/${ctx.conversationId}/images/nada`)
      .set('Authorization', ctx.auth)
      .set('User-Agent', BROWSER_UA);

    expect(foreign.status).toBe(404);
    expect(missing.status).toBe(404);
    expect(bodyOf(missing).code).toBe('IMAGE_NOT_FOUND');
  });

  it('apagar a conversa apaga as imagens dela no Storage', async () => {
    const ctx = await setup('plus', { topUp: 5_000_000 });
    const attachmentId = await generated(ctx);

    const response = await request(app(ctx, fakeImages()).app)
      .delete(`/conversations/${ctx.conversationId}`)
      .set('Authorization', ctx.auth)
      .set('User-Agent', BROWSER_UA);

    expect(response.status).toBe(204);
    expect(
      await store.read(generatedImagePath(ctx.uid, ctx.conversationId, attachmentId)),
    ).toBeNull();
    expect(conversationImagesPrefix(ctx.uid, ctx.conversationId)).toContain(ctx.uid);
  });
});

describe('GET /catalog: custo e estado da geração de imagem (#126)', () => {
  const imageGenerationOf = (response: request.Response) =>
    (response.body as { imageGeneration: unknown }).imageGeneration;

  function catalog(target: Parameters<typeof request>[0], ctx: Pick<Ctx, 'auth'>) {
    return request(target)
      .get('/catalog')
      .set('Authorization', ctx.auth)
      .set('User-Agent', BROWSER_UA);
  }

  it('Plus: indicativo (descrição típica) e teto da reserva, sem cota grátis nem contagem', async () => {
    const ctx = await setup('plus');
    const response = await catalog(app(ctx, fakeImages(okImage())).app, ctx);

    expect(response.status).toBe(200);
    // Fator 1000 nos testes: 1 nano-USD = 1 microponto. Indicativo: 300
    // caracteres (104 tokens) e 1.290 tokens de imagem a 1.000 nUSD; teto:
    // 4.000 caracteres (1.338 tokens) e 2.048 tokens de imagem.
    expect(response.body).toMatchObject({
      imageGeneration: {
        indicativeMicropoints: 1_290_104,
        worstCaseMicropoints: 2_049_338,
        dailyFree: null,
      },
    });
    expect(imageGenerationOf(response)).not.toHaveProperty('onePerConversation');
  });

  it('Free: as 5 grátis do dia aparecem e diminuem a cada imagem entregue (#151)', async () => {
    const ctx = await setup('free');
    const target = app(ctx, fakeImages(okImage())).app;

    const before = await catalog(target, ctx);
    expect(imageGenerationOf(before)).toEqual(
      expect.objectContaining({ dailyFree: { remaining: 5, limit: 5 } }),
    );

    expect((await generate(target, ctx)).status).toBe(200);
    const after = await catalog(target, ctx);
    expect(imageGenerationOf(after)).toEqual(
      expect.objectContaining({ dailyFree: { remaining: 4, limit: 5 } }),
    );
  });

  it('Free com as 5 usadas: esgotadas (0 de 5)', async () => {
    const ctx = await setup('free');
    await seedUsedFree(ctx.uid, FREE_IMAGES_PER_DAY);

    const response = await catalog(app(ctx, fakeImages(okImage())).app, ctx);

    expect(imageGenerationOf(response)).toEqual(
      expect.objectContaining({ dailyFree: { remaining: 0, limit: 5 } }),
    );
  });

  it('sem modelo de imagem configurado: imageGeneration nulo, o resto do catálogo segue', async () => {
    const ctx = await setup('plus');
    const response = await catalog(
      app({ imageModelId: `ausente-${randomUUID()}` }, fakeImages(okImage())).app,
      ctx,
    );

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ imageGeneration: null });
  });
});

describe('histórico depois de uma imagem gerada (#126)', () => {
  it('a próxima mensagem de texto leva "[imagem]" no lugar da imagem, sem ler o Storage', async () => {
    const ctx = await setup('plus', { topUp: 10_000_000 });
    const chatBodies: { messages: { role: string; content: unknown }[] }[] = [];
    const fetch = vi.fn<typeof globalThis.fetch>((url, init) => {
      if ((url as string).endsWith('/images')) return Promise.resolve(okImage()());
      chatBodies.push(JSON.parse(init?.body as string) as (typeof chatBodies)[number]);
      return Promise.resolve(sseResponse([contentChunk('É um gato.'), ...usageChunk(0.000001)]));
    });
    const target = app(ctx, { fetch }, ['allow', 'allow', 'allow']).app;
    expect((await generate(target, ctx, 'Um gato')).status).toBe(200);
    const read = vi.spyOn(store, 'read');

    const response = await request(target)
      .post(`/conversations/${ctx.conversationId}/messages`)
      .set('Authorization', ctx.auth)
      .set('User-Agent', BROWSER_UA)
      .send({ requestId: randomUUID(), modelId: ctx.textModelId, content: 'Que bicho é?' });

    expect(response.status).toBe(200);
    expect(chatBodies[0]?.messages.slice(1)).toEqual([
      { role: 'user', content: 'Um gato' },
      { role: 'assistant', content: '[imagem]' },
      { role: 'user', content: 'Que bicho é?' },
    ]);
    expect(read).not.toHaveBeenCalled();
  });
});

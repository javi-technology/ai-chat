import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { BROWSER_UA, chatApp, chatUser, seedChat, TEST_PLAN, testModel } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { contentChunk, sseResponse, usageChunk } from '../testing/openrouter';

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

async function setup(options: { plan?: object; model?: object } = {}) {
  const modelId = await seedChat(db, options);
  const user = await chatUser(db);
  return { modelId, ...user };
}

function sendNew(
  app: Parameters<typeof request>[0],
  { auth, modelId }: { auth: string; modelId: string },
  content = 'Olá',
) {
  return request(app)
    .post('/messages')
    .set('Authorization', auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId: randomUUID(), modelId, content });
}

function okOpenRouter() {
  return vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() =>
      Promise.resolve(sseResponse([contentChunk('Oi'), ...usageChunk(0.0000001)])),
    );
}

async function conversationsOf(uid: string) {
  return (await db.collection('conversations').where('uid', '==', uid).get()).docs;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('POST /messages (chat novo)', () => {
  it('cria a conversa com o envio aceito e devolve o id no start', async () => {
    const ctx = await setup();

    const response = await sendNew(
      chatApp(db, { fetch: okOpenRouter(), now: () => NOW }),
      ctx,
      'Como faço\num bolo?',
    );

    expect(response.status).toBe(200);
    const events = parseEvents(response.text);
    const [start] = events;
    expect(start?.type).toBe('start');
    expect(events.at(-1)).toEqual({ type: 'done', emptyResponse: false });
    const [conversation, ...others] = await conversationsOf(ctx.uid);
    expect(others).toEqual([]);
    expect(start).toMatchObject({ conversationId: conversation?.id });
    expect(conversation?.data()).toMatchObject({ title: 'Como faço um bolo?', messageCount: 2 });
    const messages = await db
      .collection(`conversations/${String(conversation?.id)}/messages`)
      .orderBy('position')
      .get();
    expect(messages.docs.map((doc): unknown[] => [doc.get('role'), doc.get('content')])).toEqual([
      ['user', 'Como faço\num bolo?'],
      ['assistant', 'Oi'],
    ]);
  });

  describe('envio recusado não deixa conversa vazia', () => {
    it('402 INSUFFICIENT_BALANCE', async () => {
      const ctx = await setup({ plan: { ...TEST_PLAN, allowanceNanoUsd: 100 } });

      const response = await sendNew(chatApp(db, { fetch: okOpenRouter() }), ctx);

      expect(response.status).toBe(402);
      expect(await conversationsOf(ctx.uid)).toEqual([]);
    });

    it('400 CONTEXT_TOO_LONG', async () => {
      const ctx = await setup();

      const response = await sendNew(chatApp(db, { fetch: okOpenRouter() }), ctx, 'a'.repeat(3100));

      expect(codeOf(response)).toBe('CONTEXT_TOO_LONG');
      expect(await conversationsOf(ctx.uid)).toEqual([]);
    });

    it('403 MODEL_NOT_IN_PLAN', async () => {
      const ctx = await setup();
      const outside = `model-outside-${randomUUID()}`;
      await db.doc(`models/${outside}`).set(testModel());

      const response = await sendNew(chatApp(db, { fetch: okOpenRouter() }), {
        ...ctx,
        modelId: outside,
      });

      expect(codeOf(response)).toBe('MODEL_NOT_IN_PLAN');
      expect(await conversationsOf(ctx.uid)).toEqual([]);
    });

    it('503 MODEL_UNAVAILABLE e 422 CONTENT_BLOCKED da OpenRouter', async () => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const ctx = await setup();

      for (const [upstream, code] of [
        [503, 'MODEL_UNAVAILABLE'],
        [403, 'CONTENT_BLOCKED'],
      ] as const) {
        const fetch = vi
          .fn<typeof globalThis.fetch>()
          .mockResolvedValue(new Response('{}', { status: upstream }));
        const response = await sendNew(chatApp(db, { fetch }), ctx);
        expect(codeOf(response)).toBe(code);
      }
      expect(await conversationsOf(ctx.uid)).toEqual([]);
    });

    it('429 RATE_LIMITED', async () => {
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
        const app = chatApp(db, { fetch: okOpenRouter(), now: () => NOW });
        expect((await sendNew(app, ctx)).status).toBe(200);

        const response = await sendNew(app, ctx);

        expect(codeOf(response)).toBe('RATE_LIMITED');
        expect(await conversationsOf(ctx.uid)).toHaveLength(1);
      } finally {
        await db.doc('config/rateLimits').delete();
      }
    });

    it('400 INVALID_REQUEST e 413 MESSAGE_TOO_LONG', async () => {
      const ctx = await setup();
      const app = chatApp(db, { fetch: okOpenRouter() });

      expect(codeOf(await sendNew(app, ctx, '  '))).toBe('INVALID_REQUEST');
      expect(codeOf(await sendNew(app, ctx, 'a'.repeat(100_001)))).toBe('MESSAGE_TOO_LONG');
      expect(await conversationsOf(ctx.uid)).toEqual([]);
    });
  });
});

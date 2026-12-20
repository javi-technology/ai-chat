import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { readWallet } from '../billing/credits';
import { BROWSER_UA, chatApp, chatUser, seedChat } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { contentChunk, sseResponse, usageChunk } from '../testing/openrouter';
import { appendUserMessage } from './conversations';

/**
 * Chave de idempotência por envio (#123): o envio que caiu depois de gravar a
 * mensagem e antes do `start` volta ao compositor, e o reenvio com a mesma
 * chave não pode duplicar a mensagem nem a conversa.
 */
const db = testDb();
const NOW = new Date('2026-12-03T15:00:00Z');

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

function okOpenRouter() {
  return vi
    .fn<typeof globalThis.fetch>()
    .mockImplementation(() =>
      Promise.resolve(sseResponse([contentChunk('Oi'), ...usageChunk(0.0000001)])),
    );
}

async function setup() {
  const modelId = await seedChat(db);
  const user = await chatUser(db);
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  return { modelId, ...user, conversationId: conversation.id };
}

function send(
  app: Parameters<typeof request>[0],
  { auth, modelId }: { auth: string; modelId: string },
  conversationId: string | null,
  { idempotencyKey, requestId = randomUUID() }: { idempotencyKey: string; requestId?: string },
) {
  return request(app)
    .post(conversationId === null ? '/messages' : `/conversations/${conversationId}/messages`)
    .set('Authorization', auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId, idempotencyKey, modelId, content: 'Olá' });
}

/** Conversas do usuário além da que o `setup` cria. */
async function conversationsOf({ uid, conversationId }: { uid: string; conversationId: string }) {
  const { docs } = await db.collection('conversations').where('uid', '==', uid).get();
  return docs.filter((doc) => doc.id !== conversationId);
}

async function userMessages(conversationId: string) {
  return (
    await db
      .collection(`conversations/${conversationId}/messages`)
      .where('role', '==', 'user')
      .get()
  ).docs;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('reenvio com a mesma chave de idempotência (#123)', () => {
  it('em conversa existente, depois de gravar e antes do start: 409 sem gravar, cobrar nem chamar o modelo', async () => {
    const ctx = await setup();
    const idempotencyKey = randomUUID();
    // O envio anterior gravou a mensagem e caiu antes do `start`.
    await appendUserMessage(
      db,
      ctx.uid,
      ctx.conversationId,
      { content: 'Olá', requestId: randomUUID(), modelId: ctx.modelId, idempotencyKey },
      NOW,
    );
    const before = await readWallet(db, ctx.uid);
    const fetch = okOpenRouter();
    const requestId = randomUUID();

    const response = await send(chatApp(db, { fetch, now: () => NOW }), ctx, ctx.conversationId, {
      idempotencyKey,
      requestId,
    });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      code: 'MESSAGE_ALREADY_SENT',
      message: expect.any(String) as unknown,
      conversationId: ctx.conversationId,
    });
    expect(fetch).not.toHaveBeenCalled();
    expect((await db.doc(`reservations/${ctx.uid}_${requestId}`).get()).exists).toBe(false);
    expect(await readWallet(db, ctx.uid)).toEqual(before);
    expect(await userMessages(ctx.conversationId)).toHaveLength(1);
  });

  it('em conversa existente, o reenvio depois de um envio completo não duplica', async () => {
    const ctx = await setup();
    const idempotencyKey = randomUUID();
    const fetch = okOpenRouter();
    const app = chatApp(db, { fetch, now: () => NOW });

    expect((await send(app, ctx, ctx.conversationId, { idempotencyKey })).status).toBe(200);
    const response = await send(app, ctx, ctx.conversationId, { idempotencyKey });

    expect(response.status).toBe(409);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await userMessages(ctx.conversationId)).toHaveLength(1);
  });

  it('em chat novo, o reenvio não cria segunda conversa e devolve a primeira', async () => {
    const ctx = await setup();
    const idempotencyKey = randomUUID();
    const fetch = okOpenRouter();
    const app = chatApp(db, { fetch, now: () => NOW });

    const first = await send(app, ctx, null, { idempotencyKey });
    const [start] = parseEvents(first.text);
    const response = await send(app, ctx, null, { idempotencyKey });

    expect(start?.type).toBe('start');
    const conversationId = start?.type === 'start' ? start.conversationId : null;
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'MESSAGE_ALREADY_SENT', conversationId });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await conversationsOf(ctx)).map((doc) => doc.id)).toEqual([conversationId]);
  });

  it.each([
    ['conversa existente', true],
    ['chat novo', false],
  ])(
    'falha antes de gravar (OpenRouter fora) deixa o reenvio gravar uma vez só (%s)',
    async (_, existing) => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const ctx = await setup();
      const conversationId = existing ? ctx.conversationId : null;
      const idempotencyKey = randomUUID();
      const down = vi
        .fn<typeof globalThis.fetch>()
        .mockResolvedValue(new Response('{}', { status: 503 }));
      const failedRequest = randomUUID();

      const failed = await send(chatApp(db, { fetch: down, now: () => NOW }), ctx, conversationId, {
        idempotencyKey,
        requestId: failedRequest,
      });
      const retried = await send(
        chatApp(db, { fetch: okOpenRouter(), now: () => NOW }),
        ctx,
        conversationId,
        { idempotencyKey },
      );

      expect(failed.status).toBe(503);
      expect((await db.doc(`reservations/${ctx.uid}_${failedRequest}`).get()).get('status')).toBe(
        'released',
      );
      expect(retried.status).toBe(200);
      const [created] = await conversationsOf(ctx);
      const target = existing ? ctx.conversationId : String(created?.id);
      expect(await conversationsOf(ctx)).toHaveLength(existing ? 0 : 1);
      expect(await userMessages(target)).toHaveLength(1);
    },
  );

  it('concorrente que grava primeiro: o outro recebe 409 e a reserva é liberada', async () => {
    const ctx = await setup();
    const idempotencyKey = randomUUID();
    // A outra requisição com a mesma chave grava enquanto esta abre o stream,
    // já depois da conferência que antecede a reserva.
    const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => {
      await appendUserMessage(
        db,
        ctx.uid,
        ctx.conversationId,
        { content: 'Olá', requestId: randomUUID(), modelId: ctx.modelId, idempotencyKey },
        NOW,
      );
      return sseResponse([contentChunk('Oi'), ...usageChunk(0.0000001)]);
    });
    const requestId = randomUUID();

    const response = await send(chatApp(db, { fetch, now: () => NOW }), ctx, ctx.conversationId, {
      idempotencyKey,
      requestId,
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      code: 'MESSAGE_ALREADY_SENT',
      conversationId: ctx.conversationId,
    });
    expect((await db.doc(`reservations/${ctx.uid}_${requestId}`).get()).get('status')).toBe(
      'released',
    );
    // A franquia do dia entra no envio; nada fica retido nem é debitado.
    const wallet = await readWallet(db, ctx.uid);
    expect(wallet.heldMicropoints).toBe(0);
    expect(wallet.franchiseMicropoints).toBe(1_000_000);
    expect(await userMessages(ctx.conversationId)).toHaveLength(1);
  });
});

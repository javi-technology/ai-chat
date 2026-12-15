import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { readWallet } from '../billing/credits';
import { BROWSER_UA, chatApp, chatUser, seedChat, TEST_PLAN, testModel } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { testImage } from '../testing/images';

const reads = vi.hoisted(() => ({ messages: 0, attachments: 0 }));

vi.mock('./conversations', async (importOriginal) => {
  const original = await importOriginal<typeof import('./conversations')>();
  return {
    ...original,
    listMessages: vi.fn((...args: Parameters<typeof original.listMessages>) => {
      reads.messages += 1;
      return original.listMessages(...args);
    }),
    attachmentDataUrls: vi.fn((...args: Parameters<typeof original.attachmentDataUrls>) => {
      reads.attachments += 1;
      return original.attachmentDataUrls(...args);
    }),
  };
});

const db = testDb();
const NOW = new Date('2026-12-03T18:00:00Z');
const BRANDS = ['claude', 'gpt', 'gemini'] as const;

async function brandModels(prefix: string, model: object) {
  const ids = Object.fromEntries(
    BRANDS.map((brand) => [brand, `${prefix}-${brand}-${randomUUID()}`]),
  );
  for (const id of Object.values(ids)) await db.doc(`models/${id}`).set(model);
  return ids as Record<(typeof BRANDS)[number], string>;
}

/**
 * Plus zerado (#92): está no conjunto do Free, e o modelo do próprio plano não
 * tem visão. Conversa com histórico longo, acima do contexto do Free e do Plus.
 */
async function zeroedPlusWithHistory() {
  await seedChat(db);
  const free = await brandModels('free', testModel());
  const own = await brandModels('plus', testModel({ inputModalities: ['text'] }));
  await db.doc('plans/free').set({ ...TEST_PLAN, models: free });
  await db.doc('plans/plus').set({ ...TEST_PLAN, allowanceNanoUsd: 0, models: own });
  const user = await chatUser(db, 'plus');
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 2 });
  await conversation
    .collection('messages')
    .doc('m1')
    .set({
      role: 'user',
      content: 'x'.repeat(20_000),
      position: 0,
      attachments: [{ id: 'att-1' }],
    });
  await conversation
    .collection('messages')
    .doc('m2')
    .set({ role: 'assistant', content: 'ok', position: 1 });
  return { ...user, free, own, conversationId: conversation.id };
}

function send(
  ctx: { auth: string; conversationId: string },
  modelId: string,
  body: { content: string; images?: unknown[] },
  fetch = vi.fn<typeof globalThis.fetch>(),
) {
  return request(chatApp(db, { fetch, now: () => NOW }))
    .post(`/conversations/${ctx.conversationId}/messages`)
    .set('Authorization', ctx.auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId: randomUUID(), modelId, ...body });
}

describe('modelo fora do conjunto ativo recusado antes do contexto (#92, revisão)', () => {
  beforeEach(() => {
    reads.messages = 0;
    reads.attachments = 0;
  });

  it('com imagem para modelo sem visão: 403 MODEL_NOT_IN_PLAN, não 422', async () => {
    const ctx = await zeroedPlusWithHistory();

    const response = await send(ctx, ctx.own.gpt, { content: 'Olá', images: [testImage()] });

    expect(response.status).toBe(403);
    expect((response.body as { code: string }).code).toBe('MODEL_NOT_IN_PLAN');
    expect(reads).toEqual({ messages: 0, attachments: 0 });
  });

  it('com contexto longo: 403 MODEL_NOT_IN_PLAN sem ler histórico nem anexos', async () => {
    const ctx = await zeroedPlusWithHistory();
    const fetch = vi.fn<typeof globalThis.fetch>();

    const response = await send(ctx, ctx.own.gpt, { content: 'Olá' }, fetch);

    expect(response.status).toBe(403);
    expect((response.body as { code: string }).code).toBe('MODEL_NOT_IN_PLAN');
    expect(reads).toEqual({ messages: 0, attachments: 0 });
    expect(fetch).not.toHaveBeenCalled();
    expect((await readWallet(db, ctx.uid)).heldMicropoints).toBe(0);
  });

  it('modelo do conjunto ativo segue para o contexto e esbarra no limite dele', async () => {
    const ctx = await zeroedPlusWithHistory();

    const response = await send(ctx, ctx.free.gpt, { content: 'Olá' });

    expect((response.body as { code: string }).code).toBe('CONTEXT_TOO_LONG');
    expect(reads.messages).toBe(1);
  });
});

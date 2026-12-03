import type { Timestamp } from 'firebase-admin/firestore';
import request from 'supertest';
import { catalogResponseSchema, conversationResponseSchema } from '@ai-chat/shared';
import { BROWSER_UA, chatApp, chatUser, seedChat, testModel } from '../testing/chat';
import { testDb } from '../testing/firestore';

const db = testDb();

function codeOf(response: request.Response): unknown {
  return (response.body as { code?: unknown }).code;
}
const NOW = new Date('2026-12-03T15:00:00Z');

describe('POST /conversations', () => {
  it('cria a conversa do usuário com o título', async () => {
    await seedChat(db);
    const { uid, auth } = await chatUser(db);

    const response = await request(chatApp(db, { now: () => NOW }))
      .post('/conversations')
      .set('Authorization', auth)
      .set('User-Agent', BROWSER_UA)
      .send({ title: '  Receitas  ' });

    expect(response.status).toBe(201);
    const { id, title } = conversationResponseSchema.parse(response.body);
    expect(title).toBe('Receitas');
    const doc = await db.doc(`conversations/${id}`).get();
    expect(doc.data()).toMatchObject({ uid, title: 'Receitas', messageCount: 0 });
    expect((doc.get('updatedAt') as Timestamp).toDate()).toEqual(NOW);
  });

  it('recusa título inválido com 400 INVALID_REQUEST', async () => {
    const { auth } = await chatUser(db);
    const response = await request(chatApp(db))
      .post('/conversations')
      .set('Authorization', auth)
      .send({ title: '' });
    expect(response.status).toBe(400);
    expect(codeOf(response)).toBe('INVALID_REQUEST');
  });

  it('exige usuário do ai-chat (requireAiChatUser)', async () => {
    const response = await request(chatApp(db)).post('/conversations').send({ title: 'x' });
    expect(response.status).toBe(401);
  });
});

async function conversationOf(uid: string, title = 'Antiga'): Promise<string> {
  const ref = db.collection('conversations').doc();
  await ref.set({ uid, title, messageCount: 0, createdAt: NOW, updatedAt: NOW });
  return ref.id;
}

describe('PATCH /conversations/:id', () => {
  it('renomeia a conversa do dono', async () => {
    const { uid, auth } = await chatUser(db);
    const id = await conversationOf(uid);

    const response = await request(chatApp(db))
      .patch(`/conversations/${id}`)
      .set('Authorization', auth)
      .send({ title: 'Nova' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id, title: 'Nova' });
    expect((await db.doc(`conversations/${id}`).get()).get('title')).toBe('Nova');
  });

  it('responde 404 CONVERSATION_NOT_FOUND para conversa de outro usuário ou inexistente', async () => {
    const other = await chatUser(db);
    const id = await conversationOf(other.uid);
    const { auth } = await chatUser(db);

    for (const target of [id, 'nao-existe']) {
      const response = await request(chatApp(db))
        .patch(`/conversations/${target}`)
        .set('Authorization', auth)
        .send({ title: 'Nova' });
      expect(response.status).toBe(404);
      expect(codeOf(response)).toBe('CONVERSATION_NOT_FOUND');
    }
    expect((await db.doc(`conversations/${id}`).get()).get('title')).toBe('Antiga');
  });
});

describe('DELETE /conversations/:id', () => {
  it('apaga a conversa e as mensagens do dono', async () => {
    const { uid, auth } = await chatUser(db);
    const id = await conversationOf(uid);
    await db.doc(`conversations/${id}/messages/m1`).set({ role: 'user', content: 'oi' });

    const response = await request(chatApp(db))
      .delete(`/conversations/${id}`)
      .set('Authorization', auth);

    expect(response.status).toBe(204);
    expect((await db.doc(`conversations/${id}`).get()).exists).toBe(false);
    expect((await db.doc(`conversations/${id}/messages/m1`).get()).exists).toBe(false);
  });

  it('não apaga conversa de outro usuário', async () => {
    const other = await chatUser(db);
    const id = await conversationOf(other.uid);
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db))
      .delete(`/conversations/${id}`)
      .set('Authorization', auth);

    expect(response.status).toBe(404);
    expect((await db.doc(`conversations/${id}`).get()).exists).toBe(true);
  });
});

describe('GET /catalog', () => {
  it('lista as faixas com o custo indicativo e libera só as do plano', async () => {
    const basic = await seedChat(db);
    const premium = `model-premium-${basic}`;
    await db.doc(`models/${premium}`).set(testModel({ tier: 'premium', name: 'Topo' }));
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db)).get('/catalog').set('Authorization', auth);

    expect(response.status).toBe(200);
    const catalog = catalogResponseSchema.parse(response.body);
    expect(catalog.planId).toBe('free');
    expect(catalog.tiers.map((t) => [t.tier, t.available])).toEqual([
      ['basic', true],
      ['standard', false],
      ['advanced', false],
      ['premium', false],
    ]);
    const model = catalog.tiers[0]?.models.find((m) => m.id === basic);
    // Mensagem típica: 1000 × 1 + 500 × 2 = 2.000 nUSD = 2.000 micropontos (fator 1000).
    // Contexto efetivo: o menor entre o do plano (1000) e o do modelo (128 mil).
    expect(model).toEqual({
      id: basic,
      name: 'Modelo Básico',
      indicativeMicropoints: 2000,
      contextTokens: 1000,
    });
    expect(catalog.tiers[3]?.models.map((m) => m.id)).toContain(premium);
  });

  it('credita a franquia do período antes de responder (saldo correto na tela)', async () => {
    await seedChat(db);
    const { uid, auth } = await chatUser(db);

    await request(chatApp(db, { now: () => NOW }))
      .get('/catalog')
      .set('Authorization', auth);

    const allowance = await db.doc(`users/${uid}/ledger/allowance-2026-12-03_allowance`).get();
    // Franquia de teste: 1.000.000 nUSD × 1000 / 1000 = 1.000.000 micropontos.
    expect(allowance.get('amountMicropoints')).toBe(1_000_000);
  });

  it('falha fechado com 503 PLAN_UNAVAILABLE sem plans/{planId}', async () => {
    await seedChat(db);
    await db.doc('plans/free').delete();
    const { auth } = await chatUser(db);

    const response = await request(chatApp(db)).get('/catalog').set('Authorization', auth);

    expect(response.status).toBe(503);
    expect(codeOf(response)).toBe('PLAN_UNAVAILABLE');
  });
});

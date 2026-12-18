import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { BROWSER_UA, chatApp, chatUser, seedChat, TEST_PLAN } from '../testing/chat';
import { testDb } from '../testing/firestore';

const db = testDb();
const NOW = new Date('2026-12-03T15:00:00Z');

async function stripeSubscriber() {
  const modelId = await seedChat(db);
  await db.doc('plans/plus').set({ ...TEST_PLAN, models: { gpt: modelId } });
  const user = await chatUser(db, 'plus');
  await db.doc(`users/${user.uid}`).update({ planSource: 'stripe' });
  return { modelId, ...user };
}

describe('assinante da Stripe: franquia pelo ciclo pago, não pelo mês civil (#10)', () => {
  it('GET /catalog não credita o pacote do mês civil', async () => {
    const { uid, auth } = await stripeSubscriber();

    const response = await request(chatApp(db, { now: () => NOW }))
      .get('/catalog')
      .set('Authorization', auth);

    expect(response.status).toBe(200);
    expect((await db.doc(`users/${uid}/ledger/allowance-2026-12_allowance`).get()).exists).toBe(
      false,
    );
  });

  it('o envio não credita o pacote do mês civil', async () => {
    const { uid, auth, modelId } = await stripeSubscriber();

    await request(chatApp(db, { now: () => NOW }))
      .post('/messages')
      .set('Authorization', auth)
      .set('User-Agent', BROWSER_UA)
      .send({ requestId: randomUUID(), modelId, content: 'Olá' });

    expect((await db.doc(`users/${uid}/ledger/allowance-2026-12_allowance`).get()).exists).toBe(
      false,
    );
  });
});

import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { fakeIdToken } from '../testing/auth';
import { BROWSER_UA, chatApp, seedChat } from '../testing/chat';
import { testDb, testUid } from '../testing/firestore';
import { fakeGateway, seedPaidPlans, seedProfile, type FakeGateway } from '../testing/stripe';
import { syncSubscription, updateAccount } from './accounts';
import { GRACE_PERIOD_MS } from './entitlement';
import type { SubscriptionSnapshot } from './stripe-mapper';

// Revisão sob demanda (#111): sem a `revisarAssinaturas`, as rotas que usam
// conta, plano ou saldo revisam a conta antes de responder.

const db = testDb();
const DAY = 86_400_000;
const T0 = 1_798_000_000; // segundos
const T0_MS = T0 * 1000;

beforeEach(async () => {
  await seedChat(db);
  await seedPaidPlans(db);
});

async function profile(uid: string) {
  return (await db.doc(`users/${uid}`).get()).data();
}

/** Assinante do Plus; `phone: false` simula quem não vinculou telefone. */
async function subscriber({ phone = true } = {}) {
  const uid = testUid();
  await seedProfile(db, uid, 'plus');
  await db.doc(`users/${uid}`).update({ planSource: 'stripe' });
  const token = fakeIdToken({ uid, ...(phone ? { phoneNumber: '+5511999990000' } : {}) });
  return { uid, auth: `Bearer ${token}` };
}

function snapshot(uid: string, overrides: Partial<SubscriptionSnapshot>): SubscriptionSnapshot {
  return {
    uid,
    customerId: `cus_${uid}`,
    subscriptionId: `sub_${uid}`,
    status: 'active',
    planId: 'plus',
    interval: 'month',
    currentPeriodStartMs: T0_MS,
    currentPeriodEndMs: T0_MS + 30 * DAY,
    cancelAtPeriodEnd: false,
    ...overrides,
  };
}

/** Assinatura em falha de pagamento desde T0. */
async function pastDue(uid: string) {
  await syncSubscription(db, {
    uid,
    snapshot: snapshot(uid, { status: 'past_due' }),
    eventCreated: T0,
    now: new Date(T0_MS),
  });
}

/** Assinatura cancelada no fim do período (T0 + 30 dias). */
async function canceledAtPeriodEnd(uid: string) {
  await syncSubscription(db, {
    uid,
    snapshot: snapshot(uid, { cancelAtPeriodEnd: true }),
    eventCreated: T0,
    now: new Date(T0_MS),
  });
}

/** Concessão manual do Pro que vence em T0 + 1 dia. */
async function expiringGrant(uid: string) {
  await updateAccount(db, uid, new Date(T0_MS), (account) => ({
    ...account,
    manualGrant: {
      planId: 'pro',
      endsAtMs: T0_MS + DAY,
      grantedBy: 'staff',
      reason: 'teste',
      grantedAtMs: T0_MS,
    },
  }));
}

function app(at: number, gateway: FakeGateway = fakeGateway()) {
  return chatApp(db, { now: () => new Date(at), gateway });
}

describe('revisão sob demanda nas rotas autenticadas (#111)', () => {
  it('GET /catalog rebaixa para o Free no fim da concessão manual', async () => {
    const { uid, auth } = await subscriber();
    await expiringGrant(uid);

    const response = await request(app(T0_MS + 2 * DAY))
      .get('/catalog')
      .set('Authorization', auth);

    expect(response.status).toBe(200);
    expect(await profile(uid)).toMatchObject({ planId: 'free', planSource: 'free' });
  });

  it('POST /messages rebaixa no fim do período cancelado antes de exigir o telefone do Free', async () => {
    const { uid, auth } = await subscriber({ phone: false });
    await canceledAtPeriodEnd(uid);

    const response = await request(app(T0_MS + 31 * DAY))
      .post('/messages')
      .set('Authorization', auth)
      .set('User-Agent', BROWSER_UA)
      .send({ requestId: randomUUID(), modelId: 'qualquer', content: 'Olá' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'PHONE_NOT_VERIFIED' });
    expect(await profile(uid)).toMatchObject({ planId: 'free' });
  });

  it('POST /conversations/:id/messages cancela na Stripe e rebaixa no fim da carência', async () => {
    const { uid, auth } = await subscriber({ phone: false });
    await pastDue(uid);
    const gateway = fakeGateway();

    await request(app(T0_MS + GRACE_PERIOD_MS, gateway))
      .post('/conversations/c1/messages')
      .set('Authorization', auth)
      .set('User-Agent', BROWSER_UA)
      .send({ requestId: randomUUID(), modelId: 'qualquer', content: 'Olá' });

    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', `sub_${uid}`]);
    expect(await profile(uid)).toMatchObject({ planId: 'free' });
  });

  it('GET /billing cancela na Stripe no fim da carência e já responde o Free', async () => {
    const { uid, auth } = await subscriber();
    await pastDue(uid);
    const gateway = fakeGateway();

    const response = await request(app(T0_MS + GRACE_PERIOD_MS + DAY, gateway))
      .get('/billing')
      .set('Authorization', auth);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ planId: 'free', subscription: { status: 'canceled' } });
    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', `sub_${uid}`]);
  });

  it('as rotas de assinatura também revisam a conta', async () => {
    const { uid, auth } = await subscriber();
    await expiringGrant(uid);

    await request(app(T0_MS + 2 * DAY))
      .post('/billing/subscription/cancel')
      .set('Authorization', auth);

    expect(await profile(uid)).toMatchObject({ planId: 'free' });
  });

  it('GET /me devolve o perfil já rebaixado no fim da concessão manual', async () => {
    const { uid, auth } = await subscriber();
    await expiringGrant(uid);

    const response = await request(app(T0_MS + 2 * DAY))
      .get('/me')
      .set('Authorization', auth);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ planId: 'free' });
  });

  it('conta sem revisão vencida segue sem chamar a Stripe', async () => {
    const { uid, auth } = await subscriber();
    await pastDue(uid);
    const gateway = fakeGateway();

    await request(app(T0_MS + DAY, gateway))
      .get('/billing')
      .set('Authorization', auth);

    expect(gateway.calls).toEqual([]);
    expect(await profile(uid)).toMatchObject({ planId: 'plus' });
  });
});

import express from 'express';
import request from 'supertest';
import { errorHandler } from '../errors';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { ledgerSum, seedConversionRate, testDb, testUid } from '../testing/firestore';
import { creditTopUp, readWallet } from '../billing/credits';
import { fakeGateway, seedProfile, type FakeGateway } from '../testing/stripe';
import { billingAccountRef, syncSubscription } from './accounts';
import { adminRoutes } from './admin-routes';
import { recordPayment, type StripePayment } from './charges';

const db = testDb();
const NOW = new Date('2027-01-10T12:00:00Z');
const REQUEST_ID = '6a1c8d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

function app(gateway: FakeGateway = fakeGateway()) {
  const server = express();
  server.use(express.json());
  server.use(adminRoutes({ db, verifyIdToken: fakeVerifyIdToken, now: () => NOW, gateway }));
  server.use(errorHandler);
  return server;
}

function staff(role: string | undefined, uid = 'staff-1') {
  return `Bearer ${fakeIdToken({ uid, ...(role ? { role } : {}) })}`;
}

async function auditOf(id: string) {
  return (await db.doc(`adminAudit/${id}`).get()).data();
}

describe('POST /admin/grants/plan', () => {
  it('recusa quem não é suporte nem admin com 403 FORBIDDEN', async () => {
    const target = testUid();
    await seedProfile(db, target);
    const response = await request(app())
      .post('/admin/grants/plan')
      .set('Authorization', staff(undefined))
      .send({ uid: target, planId: 'pro', endsAt: null, reason: 'teste', requestId: REQUEST_ID });
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'FORBIDDEN' });
    expect((await db.doc(`users/${target}`).get()).get('planId')).toBeUndefined();
  });

  it('suporte concede plano até a data de fim, com auditoria do ator e do motivo', async () => {
    const target = testUid();
    await seedProfile(db, target);
    const endsAt = '2027-02-10T03:00:00.000Z';

    const response = await request(app())
      .post('/admin/grants/plan')
      .set('Authorization', staff('support'))
      .send({ uid: target, planId: 'pro', endsAt, reason: 'Compensação', requestId: REQUEST_ID });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ planId: 'pro', planSource: 'manual' });
    expect((await db.doc(`users/${target}`).get()).data()).toMatchObject({
      planId: 'pro',
      planSource: 'manual',
    });
    expect((await billingAccountRef(db, target).get()).get('manualGrant')).toEqual({
      planId: 'pro',
      endsAtMs: Date.parse(endsAt),
      grantedBy: 'staff-1',
      reason: 'Compensação',
      grantedAtMs: NOW.getTime(),
    });
    expect(await auditOf(`plan-${REQUEST_ID}`)).toMatchObject({
      action: 'grant_plan',
      actorUid: 'staff-1',
      actorRole: 'support',
      targetUid: target,
      planId: 'pro',
      endsAt,
      reason: 'Compensação',
    });
  });

  it('planId null revoga a concessão e volta ao plano da assinatura (ou Free)', async () => {
    const target = testUid();
    await seedProfile(db, target);
    const grant = { uid: target, planId: 'plus', endsAt: null, reason: 'Parceria' };
    await request(app())
      .post('/admin/grants/plan')
      .set('Authorization', staff('admin'))
      .send({ ...grant, requestId: REQUEST_ID });

    const revokeId = '7b1c8d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
    const response = await request(app())
      .post('/admin/grants/plan')
      .set('Authorization', staff('admin'))
      .send({ ...grant, planId: null, reason: 'Fim da parceria', requestId: revokeId });

    expect(response.body).toEqual({ planId: 'free', planSource: 'free' });
    expect((await billingAccountRef(db, target).get()).get('manualGrant')).toBeNull();
    expect(await auditOf(`plan-${revokeId}`)).toMatchObject({ action: 'revoke_plan' });
  });

  it('recusa data de fim no passado e alvo sem perfil', async () => {
    const target = testUid();
    await seedProfile(db, target);
    const past = await request(app())
      .post('/admin/grants/plan')
      .set('Authorization', staff('admin'))
      .send({
        uid: target,
        planId: 'pro',
        endsAt: '2027-01-01T00:00:00.000Z',
        reason: 'x',
        requestId: REQUEST_ID,
      });
    expect(past.status).toBe(400);

    const missing = await request(app())
      .post('/admin/grants/plan')
      .set('Authorization', staff('admin'))
      .send({ uid: testUid(), planId: 'pro', endsAt: null, reason: 'x', requestId: REQUEST_ID });
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({ code: 'PROFILE_NOT_FOUND' });
  });
});

describe('replay da concessão de plano (#10)', () => {
  it('o mesmo requestId não sobrescreve a auditoria nem refaz a concessão', async () => {
    const target = testUid();
    await seedProfile(db, target);
    const requestId = '9d1c8d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';
    const body = { uid: target, planId: 'pro', endsAt: null, reason: 'Primeira', requestId };
    await request(app())
      .post('/admin/grants/plan')
      .set('Authorization', staff('support'))
      .send(body);

    const replay = await request(app())
      .post('/admin/grants/plan')
      .set('Authorization', staff('admin', 'staff-2'))
      .send({ ...body, planId: 'plus', reason: 'Segunda' });

    expect(replay.status).toBe(200);
    expect(replay.body).toEqual({ planId: 'pro', planSource: 'manual' });
    expect(await auditOf(`plan-${requestId}`)).toMatchObject({
      actorUid: 'staff-1',
      planId: 'pro',
      reason: 'Primeira',
    });
  });
});

describe('POST /admin/grants/credits', () => {
  it('credita como recarga, idempotente pelo requestId, com auditoria e rastro no ledger', async () => {
    const target = testUid();
    await seedProfile(db, target);
    const send = () =>
      request(app())
        .post('/admin/grants/credits')
        .set('Authorization', staff('support'))
        .send({ uid: target, points: 250, reason: 'Falha no serviço', requestId: REQUEST_ID });

    const first = await send();
    await send();

    expect(first.status).toBe(200);
    expect(await ledgerSum(db, target)).toBe(250_000_000);
    expect(
      (await db.doc(`users/${target}/ledger/manual-${REQUEST_ID}_top_up`).get()).data(),
    ).toMatchObject({
      type: 'top_up',
      source: 'manual',
      topupMicropoints: 250_000_000,
      gatewayObjectId: `credits-${REQUEST_ID}`,
    });
    expect(await auditOf(`credits-${REQUEST_ID}`)).toMatchObject({
      action: 'grant_credits',
      actorUid: 'staff-1',
      actorRole: 'support',
      targetUid: target,
      points: 250,
      reason: 'Falha no serviço',
    });
  });

  it('recusa usuário comum', async () => {
    const target = testUid();
    await seedProfile(db, target);
    const response = await request(app())
      .post('/admin/grants/credits')
      .set('Authorization', staff(undefined))
      .send({ uid: target, points: 1, reason: 'x', requestId: REQUEST_ID });
    expect(response.status).toBe(403);
    expect(await ledgerSum(db, target)).toBe(0);
  });
});

describe('POST /admin/refunds (reembolso pelo CDC, #10)', () => {
  const DAY = 86_400_000;
  /** Id de pagamento no formato da Stripe (sem hífen). */
  const pi = (uid: string) => `pi_${uid.replaceAll('-', '')}`;

  async function seedTopUp(uid: string, paidAtMs = NOW.getTime() - DAY) {
    await seedProfile(db, uid);
    await creditTopUp(db, { uid, eventId: `topup-cs_${uid}`, micropoints: 8_000_000 });
    const payment: Omit<StripePayment, 'reversal'> = {
      uid,
      kind: 'top_up',
      objectId: `cs_${uid}`,
      subscriptionId: null,
      planId: null,
      interval: null,
      periodStartMs: null,
      periodEndMs: null,
      firstCharge: true,
      paidAtMs,
      amountBrlCents: 2000,
    };
    await recordPayment(db, pi(uid), payment);
  }

  async function seedSubscriptionCharge(uid: string, firstCharge: boolean) {
    await seedProfile(db, uid);
    await syncSubscription(db, {
      uid,
      eventCreated: Math.floor(NOW.getTime() / 1000) - 3600,
      snapshot: {
        uid,
        customerId: `cus_${uid}`,
        subscriptionId: `sub_${uid}`,
        status: 'active',
        planId: 'plus',
        interval: 'month',
        currentPeriodStartMs: NOW.getTime() - DAY,
        currentPeriodEndMs: NOW.getTime() + 29 * DAY,
        cancelAtPeriodEnd: false,
      },
    });
    await recordPayment(db, pi(uid), {
      uid,
      kind: 'subscription',
      objectId: `in_${uid}`,
      subscriptionId: `sub_${uid}`,
      planId: 'plus',
      interval: 'month',
      periodStartMs: NOW.getTime() - DAY,
      periodEndMs: NOW.getTime() + 29 * DAY,
      firstCharge,
      paidAtMs: NOW.getTime() - DAY,
      amountBrlCents: 3000,
    });
  }

  function refund(uid: string, role: string | null = 'support', target = uid) {
    return {
      role,
      body: {
        uid: target,
        paymentIntentId: pi(uid),
        reason: 'Arrependimento',
        requestId: REQUEST_ID,
      },
    };
  }

  async function send(gateway: FakeGateway, { role, body }: ReturnType<typeof refund>) {
    return request(app(gateway))
      .post('/admin/refunds')
      .set('Authorization', staff(role ?? undefined))
      .send(body);
  }

  it('recusa quem não é da equipe com 403 FORBIDDEN', async () => {
    const uid = testUid();
    await seedTopUp(uid);
    const gateway = fakeGateway();

    const response = await send(gateway, refund(uid, null));

    expect(response.status).toBe(403);
    expect(gateway.calls).toEqual([]);
  });

  it('reembolsa a recarga em até 7 dias: Stripe, créditos não usados retirados e auditoria', async () => {
    const uid = testUid();
    await seedTopUp(uid);
    const gateway = fakeGateway();

    const response = await send(gateway, refund(uid));

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ refunded: true, planId: 'free' });
    expect(gateway.calls).toEqual([['refundPayment', pi(uid), `refund:${pi(uid)}`]]);
    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 0 });
    expect(await ledgerSum(db, uid)).toBe(0);
    expect(await auditOf(`refund-${REQUEST_ID}`)).toMatchObject({
      action: 'refund',
      actorUid: 'staff-1',
      actorRole: 'support',
      targetUid: uid,
      paymentIntentId: pi(uid),
      kind: 'top_up',
      reason: 'Arrependimento',
    });
  });

  it('reembolsa a primeira cobrança da assinatura: cancela na Stripe e vai para o Free', async () => {
    const uid = testUid();
    await seedSubscriptionCharge(uid, true);
    const gateway = fakeGateway();

    const response = await send(gateway, refund(uid));

    expect(response.status).toBe(200);
    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', `sub_${uid}`]);
    expect((await db.doc(`users/${uid}`).get()).get('planId')).toBe('free');
  });

  it('a renovação não dá direito: 409 REFUND_NOT_ELIGIBLE sem chamar a Stripe', async () => {
    const uid = testUid();
    await seedSubscriptionCharge(uid, false);
    const gateway = fakeGateway();

    const response = await send(gateway, refund(uid));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'REFUND_NOT_ELIGIBLE' });
    expect(gateway.calls).toEqual([]);
  });

  it('até 7 dias corridos do pagamento; depois, 409 REFUND_WINDOW_EXPIRED', async () => {
    const onTime = testUid();
    const late = testUid();
    await seedTopUp(onTime, NOW.getTime() - 7 * DAY);
    await seedTopUp(late, NOW.getTime() - 7 * DAY - 1);
    const gateway = fakeGateway();

    expect((await send(gateway, refund(onTime))).status).toBe(200);
    const response = await send(gateway, {
      ...refund(late),
      body: { ...refund(late).body, requestId: '7b1c8d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f' },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'REFUND_WINDOW_EXPIRED' });
    expect(gateway.calls).toHaveLength(1);
  });

  it('cobrança de outro usuário ou inexistente: 404 PAYMENT_NOT_FOUND', async () => {
    const owner = testUid();
    const other = testUid();
    await seedTopUp(owner);
    await seedProfile(db, other);
    const gateway = fakeGateway();

    const response = await send(gateway, refund(owner, 'admin', other));

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ code: 'PAYMENT_NOT_FOUND' });
    expect(gateway.calls).toEqual([]);
  });

  it('cobrança já revertida: 409 PAYMENT_ALREADY_REVERSED', async () => {
    const uid = testUid();
    await seedTopUp(uid);
    const gateway = fakeGateway();
    await send(gateway, refund(uid));

    const response = await send(gateway, {
      ...refund(uid),
      body: { ...refund(uid).body, requestId: '8c1c8d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f' },
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'PAYMENT_ALREADY_REVERSED' });
  });
});

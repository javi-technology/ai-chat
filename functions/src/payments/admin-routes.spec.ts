import express from 'express';
import request from 'supertest';
import { errorHandler } from '../errors';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { ledgerSum, seedConversionRate, testDb, testUid } from '../testing/firestore';
import { seedProfile } from '../testing/stripe';
import { billingAccountRef } from './accounts';
import { adminRoutes } from './admin-routes';

const db = testDb();
const NOW = new Date('2027-01-10T12:00:00Z');
const REQUEST_ID = '6a1c8d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

function app() {
  const server = express();
  server.use(express.json());
  server.use(adminRoutes({ db, verifyIdToken: fakeVerifyIdToken, now: () => NOW }));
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

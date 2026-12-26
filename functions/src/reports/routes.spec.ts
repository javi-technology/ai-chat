import express from 'express';
import request from 'supertest';
import { Timestamp } from 'firebase-admin/firestore';
import { monthlyReportSchema, type MonthlyReport, type ReportBucket } from '@ai-chat/shared';
import { errorHandler } from '../errors';
import { recordPayment, type StripePayment } from '../payments/charges';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { testDb, testUid } from '../testing/firestore';
import { CLASSIFIER_COSTS, IMAGE_COSTS, recordImageCost } from './cost-records';
import { reportRoutes } from './routes';

const db = testDb();
const MONTH = '2041-03';
const MID = new Date('2041-03-15T12:00:00Z');
const NOW = new Date('2041-04-10T12:00:00Z');
const FULL = { brlPerUsdE4: 54_000, openrouterFeeBps: 550, paymentFeeBps: 400, taxBps: 600 };
const NONE = { brlPerUsdE4: null, openrouterFeeBps: null, paymentFeeBps: null, taxBps: null };
const REPORT = `/admin/reports/monthly/${MONTH}`;
const PARAMETERS = `${REPORT}/parameters`;

beforeEach(async () => {
  for (const name of [CLASSIFIER_COSTS, IMAGE_COSTS, 'stripePayments', 'monthlyParameters']) {
    await db.recursiveDelete(db.collection(name));
  }
  const ledger = await db
    .collectionGroup('ledger')
    .where('createdAt', '>=', new Date('2041-01-01T00:00:00Z'))
    .get();
  await Promise.all(ledger.docs.map((doc) => doc.ref.delete()));
});

function app(now = NOW) {
  const server = express();
  server.use(express.json());
  server.use(reportRoutes({ db, verifyIdToken: fakeVerifyIdToken, now: () => now }));
  server.use(errorHandler);
  return server;
}

const as = (role?: string) =>
  `Bearer ${fakeIdToken({ uid: 'staff-1', ...(role ? { role } : {}) })}`;

async function report(now = NOW): Promise<MonthlyReport> {
  const response = await request(app(now)).get(REPORT).set('Authorization', as('admin'));
  expect(response.status).toBe(200);
  return monthlyReportSchema.parse(response.body);
}

function rowOf(body: MonthlyReport, bucket: ReportBucket) {
  const row = body.rows.find((candidate) => candidate.bucket === bucket);
  if (!row) throw new Error(`Sem a linha ${bucket}.`);
  return row;
}

let next = 0;
async function ledger(type: 'usage' | 'refund', costNanoUsd: number, extra: object = {}) {
  next += 1;
  await db.doc(`users/${testUid()}/ledger/r${String(next)}_${type}`).set({
    type,
    costNanoUsd,
    createdAt: Timestamp.fromDate(MID),
    ...extra,
  });
}

async function classifier(day: string, planId: string | null, costNanoUsd: number, unknown = 0) {
  await db.doc(`${CLASSIFIER_COSTS}/${day}_${planId ?? 'none'}`).set({
    day,
    month: day.slice(0, 7),
    planId,
    costNanoUsd,
    calls: 1,
    callsWithoutCost: unknown,
  });
}

async function pay(id: string, change: Partial<StripePayment> = {}) {
  await recordPayment(db, `pi_${id}`, {
    uid: 'u',
    kind: 'subscription',
    objectId: `in_${id}`,
    subscriptionId: 'sub_1',
    planId: 'plus',
    interval: 'month',
    periodStartMs: MID.getTime(),
    periodEndMs: null,
    firstCharge: true,
    paidAtMs: MID.getTime(),
    amountBrlCents: 3_000,
    ...change,
  });
}

/** Registro de classificador antes do mês: o mês inteiro foi coberto. */
const recordingSinceBefore = () => classifier('2041-02-10', 'free', 5);

describe('acesso ao relatório (#135)', () => {
  const calls = [
    ['GET', REPORT],
    ['GET', PARAMETERS],
    ['PUT', PARAMETERS],
  ] as const;
  const call = (method: 'GET' | 'PUT', path: string) =>
    method === 'GET' ? request(app()).get(path) : request(app()).put(path).send(FULL);

  it.each(calls)('%s %s sem autenticação: 401', async (method, path) => {
    expect((await call(method, path)).status).toBe(401);
  });

  it.each(calls)('%s %s para usuário comum e para suporte: 403', async (method, path) => {
    for (const role of [undefined, 'support']) {
      const response = await call(method, path).set('Authorization', as(role));
      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ code: 'FORBIDDEN' });
    }
    expect((await db.doc(`monthlyParameters/${MONTH}`).get()).exists).toBe(false);
  });
});

describe('câmbio e taxas do mês (#135)', () => {
  it('mês sem lançamento devolve "sem dado", nunca zero', async () => {
    const response = await request(app()).get(PARAMETERS).set('Authorization', as('admin'));
    expect(response.body).toEqual({ month: MONTH, parameters: NONE });
  });

  it('grava, devolve e registra na auditoria o valor anterior e o novo', async () => {
    const put = (body: object) =>
      request(app()).put(PARAMETERS).set('Authorization', as('admin')).send(body);
    expect((await put(FULL)).body).toEqual({ month: MONTH, parameters: FULL });
    const changed = { ...FULL, taxBps: null };
    expect((await put(changed)).status).toBe(200);

    const read = await request(app()).get(PARAMETERS).set('Authorization', as('admin'));
    expect(read.body).toEqual({ month: MONTH, parameters: changed });
    const audits = await db.collection('adminAudit').where('month', '==', MONTH).get();
    expect(audits.docs.map((doc) => doc.data())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'set_monthly_parameters',
          actorUid: 'staff-1',
          actorRole: 'admin',
          before: FULL,
          after: changed,
        }),
      ]),
    );
  });

  it('recusa corpo incompleto e mês inválido', async () => {
    const put = (path: string, body: object) =>
      request(app()).put(path).set('Authorization', as('admin')).send(body);
    expect((await put(PARAMETERS, { brlPerUsdE4: 54_000 })).status).toBe(400);
    expect((await put('/admin/reports/monthly/2041-13/parameters', FULL)).status).toBe(400);
  });

  it('documento fora do formato vale "sem dado"', async () => {
    await db.doc(`monthlyParameters/${MONTH}`).set({ ...FULL, brlPerUsdE4: '5,40' });
    expect((await report()).parameters).toEqual(NONE);
  });
});

describe('GET /admin/reports/monthly/:month (#135)', () => {
  it('soma custo, receita e margem por plano, com total', async () => {
    await db.doc(`monthlyParameters/${MONTH}`).set(FULL);
    await recordingSinceBefore();
    await ledger('usage', 1_500_000_000, { planId: 'plus', absorbedNanoUsd: 100 });
    await ledger('refund', 200, { planId: 'plus' });
    await classifier('2041-03-10', 'plus', 300_000_000);
    await classifier('2041-03-11', 'plus', 200_000_000);
    await recordImageCost(db, {
      planId: 'free',
      costNanoUsd: 1_300_000,
      paidBy: 'product',
      model: 'm',
      now: MID,
    });
    await recordImageCost(db, {
      planId: 'plus',
      costNanoUsd: 1_300_000,
      paidBy: 'user',
      model: 'm',
      now: MID,
    });
    await pay('a');
    await pay('b', { kind: 'top_up', planId: null, periodStartMs: null, amountBrlCents: 5_000 });

    const body = await report();

    expect(body.rows.map((row) => row.bucket)).toEqual([
      'free',
      'plus',
      'pro',
      'no_plan',
      'top_ups',
    ]);
    expect(rowOf(body, 'plus')).toEqual({
      bucket: 'plus',
      revenueBrlCents: 3_000,
      revenueNanoUsd: 5_555_555_555,
      usageNanoUsd: 1_500_000_000,
      absorbedNanoUsd: 100,
      refundedNanoUsd: 200,
      classifierNanoUsd: 500_000_000,
      // A imagem paga já está no ledger: não soma de novo.
      freeImageNanoUsd: 0,
      totalCostNanoUsd: 2_000_000_000,
      totalCostBrlCents: 1_140,
      paymentFeeBrlCents: 120,
      taxBrlCents: 180,
      marginBrlCents: 1_560,
      marginBps: 5_200,
    });
    expect(rowOf(body, 'free')).toMatchObject({
      revenueBrlCents: 0,
      freeImageNanoUsd: 1_300_000,
      totalCostBrlCents: 1,
      marginBrlCents: -1,
      marginBps: null,
    });
    expect(rowOf(body, 'top_ups')).toMatchObject({
      revenueBrlCents: 5_000,
      totalCostNanoUsd: 0,
      marginBrlCents: 4_500,
    });
    expect(body.total).toMatchObject({
      revenueBrlCents: 8_000,
      totalCostNanoUsd: 2_001_300_000,
      marginBrlCents: 6_059,
    });
    expect(body.images).toEqual({
      free: { count: 1, withoutCost: 0, costNanoUsd: 1_300_000 },
      paid: { count: 1, withoutCost: 0, costNanoUsd: 1_300_000 },
    });
    expect(body.recordingStartedAt).toBe('2041-02-10T03:00:00.000Z');
    expect(body.warnings).toEqual([]);
  });

  it('sem câmbio nem taxas: receita em reais e custo em dólar existem, o resto é sem dado', async () => {
    await recordingSinceBefore();
    await pay('a');
    const body = await report();
    expect(body.parameters).toEqual(NONE);
    expect(rowOf(body, 'plus')).toMatchObject({
      revenueBrlCents: 3_000,
      revenueNanoUsd: null,
      totalCostNanoUsd: 0,
      totalCostBrlCents: null,
      paymentFeeBrlCents: null,
      taxBrlCents: null,
      marginBrlCents: null,
      marginBps: null,
    });
    expect(body.total.marginBrlCents).toBeNull();
  });

  it('lançamento sem plano, ausente ou null, fica em "sem plano" e entra no total', async () => {
    await recordingSinceBefore();
    await ledger('usage', 10);
    await ledger('usage', 20, { planId: null });
    await classifier('2041-03-10', null, 5);
    const body = await report();
    expect(rowOf(body, 'no_plan')).toMatchObject({ usageNanoUsd: 30, totalCostNanoUsd: 35 });
    expect(rowOf(body, 'free')).toMatchObject({ usageNanoUsd: 0, totalCostNanoUsd: 0 });
    expect(body.total.totalCostNanoUsd).toBe(35);
  });

  it('mês anterior ao registro: classificador, imagem, custo total e margem sem dado', async () => {
    await db.doc(`monthlyParameters/${MONTH}`).set(FULL);
    await classifier('2041-04-02', 'free', 5);
    await ledger('usage', 10, { planId: 'pro' });
    const body = await report();
    expect(rowOf(body, 'pro')).toMatchObject({
      usageNanoUsd: 10,
      classifierNanoUsd: null,
      freeImageNanoUsd: null,
      totalCostNanoUsd: null,
      marginBrlCents: null,
    });
    expect(body.total.totalCostNanoUsd).toBeNull();
    expect(body.images).toBeNull();
    expect(body.warnings).toEqual(['cost_not_recorded']);
  });

  it('avisa o que deixa o mês incompleto', async () => {
    await classifier('2041-03-10', 'plus', 5, 1);
    await recordImageCost(db, {
      planId: 'free',
      costNanoUsd: null,
      paidBy: 'product',
      model: 'm',
      now: new Date('2041-03-05T12:00:00Z'),
    });
    await pay('a', { amountBrlCents: null });
    const body = await report(MID);
    expect(body.recordingStartedAt).toBe('2041-03-05T12:00:00.000Z');
    expect(body.images?.free).toEqual({ count: 1, withoutCost: 1, costNanoUsd: 0 });
    expect(body.warnings).toEqual([
      'month_in_progress',
      'cost_partially_recorded',
      'classifier_cost_estimated',
      'free_image_without_cost',
      'payment_without_amount',
    ]);
  });

  it('anual conta 1/12 e o reembolso de outro mês entra negativo', async () => {
    await pay('ano', {
      planId: 'pro',
      interval: 'year',
      periodStartMs: Date.parse('2040-04-15T12:00:00Z'),
      paidAtMs: Date.parse('2040-04-15T12:00:00Z'),
      amountBrlCents: 90_000,
    });
    await pay('velho', {
      periodStartMs: Date.parse('2041-02-20T12:00:00Z'),
      paidAtMs: Date.parse('2041-02-20T12:00:00Z'),
    });
    await db
      .doc('stripePayments/pi_velho')
      .update({ reversal: { cause: 'refund', eventId: 'e', atMs: MID.getTime() } });
    const body = await report();
    expect(rowOf(body, 'pro').revenueBrlCents).toBe(7_500);
    expect(rowOf(body, 'plus').revenueBrlCents).toBe(-3_000);
  });

  it('mês inválido ou que ainda não começou: 400', async () => {
    for (const month of ['2041-3', '2041-05']) {
      const response = await request(app())
        .get(`/admin/reports/monthly/${month}`)
        .set('Authorization', as('admin'));
      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'INVALID_REQUEST' });
    }
  });
});

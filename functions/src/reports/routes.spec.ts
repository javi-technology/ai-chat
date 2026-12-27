import express from 'express';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { FieldValue, Timestamp } from 'firebase-admin/firestore';
import { monthlyReportSchema, type MonthlyReport, type ReportBucket } from '@ai-chat/shared';
import { errorHandler } from '../errors';
import { recordPayment, type StripePayment } from '../payments/charges';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { clearReservations, testDb, testUid } from '../testing/firestore';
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
  await clearReservations(db);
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

async function report(now = NOW, month = MONTH): Promise<MonthlyReport> {
  const response = await request(app(now))
    .get(`/admin/reports/monthly/${month}`)
    .set('Authorization', as('admin'));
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

afterEach(() => {
  vi.restoreAllMocks();
});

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
    const info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
    expect((await put(changed)).status).toBe(200);
    // O ator fica só na auditoria: log não leva dado pessoal.
    expect(info).toHaveBeenCalledWith('reports.parameters_set', { month: MONTH });
    expect(JSON.stringify(info.mock.calls)).not.toContain('staff-1');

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
      reconcilable: true,
      now: MID,
    });
    await recordImageCost(db, {
      planId: 'plus',
      costNanoUsd: 1_300_000,
      paidBy: 'user',
      model: 'm',
      reconcilable: true,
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
      marginIncomplete: false,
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
    expect(body.warnings).toEqual([{ code: 'cost_not_recorded', count: null }]);
  });

  describe('dado faltante nunca vira zero: fica sem dado e a margem sai incompleta', () => {
    const INCOMPLETE = { marginBrlCents: null, marginBps: null, marginIncomplete: true };
    const freeImage = (costNanoUsd: number | null) =>
      recordImageCost(db, {
        planId: 'free',
        costNanoUsd,
        paidBy: 'product',
        model: 'm',
        reconcilable: false,
        now: MID,
      });

    beforeEach(async () => {
      await db.doc(`monthlyParameters/${MONTH}`).set(FULL);
      await recordingSinceBefore();
    });

    it('mês com tudo registrado sai completo', async () => {
      await ledger('usage', 10, { planId: 'plus' });
      await freeImage(10);
      await pay('a');
      const body = await report();
      expect([...body.rows, body.total].map((row) => row.marginIncomplete)).not.toContain(true);
      expect(body.total.marginBrlCents).not.toBeNull();
      expect(body.warnings).toEqual([]);
    });

    it('imagem grátis sem custo, mesmo com outra que tem', async () => {
      await freeImage(1_300_000);
      await freeImage(null);
      const body = await report();
      const missing = { freeImageNanoUsd: null, totalCostNanoUsd: null, totalCostBrlCents: null };
      expect(rowOf(body, 'free')).toMatchObject({ ...missing, ...INCOMPLETE });
      expect(body.total).toMatchObject({ ...missing, ...INCOMPLETE });
      expect(rowOf(body, 'plus')).toMatchObject({ marginBrlCents: 0, marginIncomplete: false });
      expect(body.warnings).toEqual([{ code: 'free_image_without_cost', count: 1 }]);
    });

    it.each([
      ['assinatura', 'plus', {}],
      ['recarga', 'top_ups', { kind: 'top_up', planId: null, periodStartMs: null }],
    ] as const)('pagamento de %s sem valor', async (_, bucket, change) => {
      await pay('ok', change);
      await pay('sem-valor', { ...change, amountBrlCents: null });
      const body = await report();
      const missing = {
        revenueBrlCents: null,
        revenueNanoUsd: null,
        paymentFeeBrlCents: null,
        taxBrlCents: null,
      };
      expect(rowOf(body, bucket)).toMatchObject({ ...missing, ...INCOMPLETE });
      expect(body.total).toMatchObject({ ...missing, ...INCOMPLETE });
      expect(rowOf(body, 'pro')).toMatchObject({ revenueBrlCents: 0, marginIncomplete: false });
      expect(body.warnings).toEqual([{ code: 'payment_without_amount', count: 1 }]);
    });

    it.each([
      ['null', { costNanoUsd: null }],
      ['ausente', { costNanoUsd: FieldValue.delete() }],
      ['fora do formato', { costNanoUsd: 1.5 }],
    ])('usage com custo %s', async (_, change) => {
      await ledger('usage', 10, { planId: 'plus' });
      await ledger('usage', 10, { planId: 'plus' });
      const [doc] = (await db.collectionGroup('ledger').where('createdAt', '==', MID).get()).docs;
      await doc?.ref.update(change);
      const body = await report();
      const missing = { usageNanoUsd: null, totalCostNanoUsd: null };
      expect(rowOf(body, 'plus')).toMatchObject({ ...missing, ...INCOMPLETE });
      expect(body.total).toMatchObject({ ...missing, ...INCOMPLETE });
      expect(body.warnings).toEqual([{ code: 'usage_without_cost', count: 1 }]);
    });

    it('estorno sem custo: só o valor informativo fica sem dado, com aviso próprio', async () => {
      await ledger('refund', 10, { planId: 'plus', costNanoUsd: null });
      const body = await report();
      expect(rowOf(body, 'plus')).toMatchObject({
        refundedNanoUsd: null,
        marginBrlCents: 0,
        marginIncomplete: false,
      });
      expect(body.warnings).toEqual([{ code: 'refund_without_cost', count: 1 }]);
    });

    it('imagem paga sem custo e sem geração para reconciliar: o ledger nunca terá o custo', async () => {
      const paid = { planId: 'plus', costNanoUsd: null, paidBy: 'user', model: 'm' } as const;
      await recordImageCost(db, { ...paid, reconcilable: true, now: MID });
      const pending = await report();
      expect(rowOf(pending, 'plus')).toMatchObject({ usageNanoUsd: 0, marginIncomplete: false });
      expect(pending.warnings).toEqual([]);

      await recordImageCost(db, { ...paid, reconcilable: false, now: MID });
      const lost = await report();
      expect(rowOf(lost, 'plus')).toMatchObject({ usageNanoUsd: null, ...INCOMPLETE });
      expect(lost.warnings).toEqual([{ code: 'paid_image_without_cost', count: 1 }]);
    });

    it('classificador sem custo conta pelo pior caso, e a margem sai marcada', async () => {
      await classifier('2041-03-10', 'plus', 5, 1);
      const body = await report();
      expect(rowOf(body, 'plus')).toMatchObject({
        classifierNanoUsd: 5,
        marginBrlCents: -1,
        marginIncomplete: true,
      });
      expect(body.total.marginIncomplete).toBe(true);
      expect(rowOf(body, 'pro').marginIncomplete).toBe(false);
      expect(body.warnings).toEqual([{ code: 'classifier_cost_estimated', count: 1 }]);
    });
  });

  describe('documento malformado não derruba o relatório', () => {
    const INCOMPLETE = { marginBrlCents: null, marginIncomplete: true };
    const IMAGE = {
      planId: 'free',
      costNanoUsd: 10,
      paidBy: 'product',
      model: 'm',
      reconcilable: true,
      month: MONTH,
      createdAt: Timestamp.fromDate(MID),
    };
    const PAYMENT = {
      uid: 'uid-secreto',
      kind: 'subscription',
      objectId: 'in_x',
      subscriptionId: 'sub_1',
      planId: 'plus',
      interval: 'month',
      periodStartMs: MID.getTime(),
      periodEndMs: null,
      firstCharge: true,
      paidAtMs: MID.getTime(),
      amountBrlCents: 3_000,
      reversal: null,
    };
    const DEL = FieldValue.delete();
    const errors = () => vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    async function malformed(path: string, base: object, change: object) {
      await db.doc(path).set(base);
      await db.doc(path).update(change);
    }

    beforeEach(async () => {
      await db.doc(`monthlyParameters/${MONTH}`).set(FULL);
      await recordingSinceBefore();
    });

    it.each([
      ['custo ausente', { costNanoUsd: DEL }, 'free_image_without_cost'],
      ['custo em texto', { costNanoUsd: '10' }, 'free_image_without_cost'],
      ['custo negativo', { costNanoUsd: -1 }, 'free_image_without_cost'],
      ['sem quem paga', { paidBy: DEL }, 'invalid_document'],
      ['sem nenhuma data', { createdAt: DEL, month: DEL }, 'invalid_document'],
      ['data anterior a 1970', { createdAt: Timestamp.fromMillis(-1000) }, 'invalid_document'],
      ['data em texto', { createdAt: 'ontem' }, 'invalid_document'],
      ['data nula e sem mês', { createdAt: null, month: DEL }, 'invalid_document'],
    ])('imagem com %s', async (_, change, code) => {
      const error = errors();
      await malformed('imageCosts/ruim', IMAGE, change);
      const body = await report();
      expect(rowOf(body, 'free')).toMatchObject({ freeImageNanoUsd: null, ...INCOMPLETE });
      expect(body.total).toMatchObject(INCOMPLETE);
      expect(body.warnings).toEqual([{ code, count: 1 }]);
      expect(error.mock.calls).toEqual([
        ['reports.invalid_document', { collection: 'imageCosts', documentId: 'ruim' }],
      ]);
    });

    it('imagem sem o mês ou sem a data de criação ainda é achada pela outra', async () => {
      errors();
      await malformed('imageCosts/a', IMAGE, { month: DEL });
      await malformed('imageCosts/b', IMAGE, { createdAt: DEL });
      await malformed('imageCosts/c', { ...IMAGE, month: '2041-02' }, { createdAt: DEL });
      const body = await report();
      expect(rowOf(body, 'free').freeImageNanoUsd).toBe(20);
      expect(body.warnings).toEqual([]);
    });

    it('imagem sem plano fica em "sem plano"', async () => {
      await malformed('imageCosts/a', IMAGE, { planId: DEL });
      expect(rowOf(await report(), 'no_plan').freeImageNanoUsd).toBe(10);
    });

    it.each([
      ['valor ausente', { amountBrlCents: DEL }, 'plus', 'payment_without_amount'],
      ['valor em texto', { amountBrlCents: '3000' }, 'plus', 'payment_without_amount'],
      ['tipo ausente', { kind: DEL }, 'plus', 'invalid_document'],
      ['intervalo ausente', { interval: DEL }, 'plus', 'invalid_document'],
      ['reversão ilegível', { reversal: { cause: 'refund' } }, 'plus', 'invalid_document'],
      ['nenhuma data', { periodStartMs: DEL, paidAtMs: DEL }, 'plus', 'invalid_document'],
      [
        'data negativa e sem período',
        { periodStartMs: DEL, paidAtMs: -1 },
        'plus',
        'invalid_document',
      ],
      ['data NaN e sem período', { periodStartMs: DEL, paidAtMs: NaN }, 'plus', 'invalid_document'],
      ['data negativa, com período', { paidAtMs: -1 }, 'plus', 'invalid_document'],
      ['plano desconhecido', { planId: 'max', amountBrlCents: null }, 'no_plan', null],
    ] as const)('pagamento com %s', async (_, change, bucket, code) => {
      const error = errors();
      await malformed('stripePayments/pi_ruim', PAYMENT, change);
      const body = await report();
      expect(rowOf(body, bucket)).toMatchObject({ revenueBrlCents: null, ...INCOMPLETE });
      expect(body.total).toMatchObject(INCOMPLETE);
      expect(body.warnings).toEqual([{ code: code ?? 'payment_without_amount', count: 1 }]);
      if (code === null) return;
      expect(error.mock.calls).toEqual([
        ['reports.invalid_document', { collection: 'stripePayments', documentId: 'pi_ruim' }],
      ]);
    });

    it('recarga sem data de pagamento não some do relatório', async () => {
      errors();
      const topUp = { ...PAYMENT, kind: 'top_up', planId: null, periodStartMs: null };
      await malformed('stripePayments/pi_r', topUp, { paidAtMs: DEL });
      const body = await report();
      expect(rowOf(body, 'top_ups')).toMatchObject({ revenueBrlCents: null, ...INCOMPLETE });
    });

    it('imagem com data ilegível e gravada em outro mês não afeta este', async () => {
      const other = { ...IMAGE, month: '2041-02' };
      await malformed('imageCosts/a', other, { createdAt: Timestamp.fromMillis(-1000) });
      expect((await report()).warnings).toEqual([]);
    });

    it('consumo com custo absurdo fica sem dado, em vez de estourar a soma', async () => {
      await ledger('usage', Number.MAX_SAFE_INTEGER, { planId: 'plus' });
      await ledger('usage', Number.MAX_SAFE_INTEGER, { planId: 'plus' });
      const body = await report();
      expect(rowOf(body, 'plus')).toMatchObject({ usageNanoUsd: null, ...INCOMPLETE });
      expect(body.warnings).toEqual([{ code: 'usage_without_cost', count: 2 }]);
    });

    describe.each([
      8_640_000_000_000_000,
      8_639_999_999_999_999,
      Infinity,
      9_007_199_254_740_991,
      -Infinity,
      NaN,
      -9_007_199_254_740_991,
      -8_640_000_000_000_001,
      -Number.MAX_VALUE,
      Number.MAX_VALUE,
    ])('instante impossível %s', (instant) => {
      const ANNUAL = { ...PAYMENT, interval: 'year', amountBrlCents: 30_000 };
      const TOP_UP = { ...PAYMENT, kind: 'top_up', planId: null, periodStartMs: null };

      it.each([
        ['início do anual', ANNUAL, { periodStartMs: instant }, 'plus'],
        [
          'início do anual, sem data de pagamento',
          ANNUAL,
          { periodStartMs: instant, paidAtMs: DEL },
          'plus',
        ],
        ['as duas datas do mensal', PAYMENT, { periodStartMs: instant, paidAtMs: instant }, 'plus'],
        ['data da recarga', TOP_UP, { paidAtMs: instant }, 'top_ups'],
        ['data da reversão', PAYMENT, { reversal: { cause: 'refund', atMs: instant } }, 'plus'],
      ] as const)('%s: sem dado, com aviso', async (_, base, change, bucket) => {
        const error = errors();
        await malformed('stripePayments/pi_ruim', base, change);
        const body = await report();
        expect(rowOf(body, bucket)).toMatchObject({ revenueBrlCents: null, ...INCOMPLETE });
        expect(body.warnings).toEqual([{ code: 'invalid_document', count: 1 }]);
        expect(error.mock.calls).toEqual([
          ['reports.invalid_document', { collection: 'stripePayments', documentId: 'pi_ruim' }],
        ]);
      });

      it('data da imagem gravada como número', async () => {
        errors();
        await malformed('imageCosts/ruim', IMAGE, { createdAt: instant });
        const body = await report();
        expect(rowOf(body, 'free')).toMatchObject({ freeImageNanoUsd: null, ...INCOMPLETE });
        expect(body.warnings).toEqual([{ code: 'invalid_document', count: 1 }]);
      });
    });

    describe('cada documento tem um destino só: soma do seu mês ou invalid_document', () => {
      /** Fim, excluído, de dezembro de 2099 em São Paulo; o teto é o milissegundo anterior. */
      const END_MS = Date.parse('2100-01-01T03:00:00Z');
      const CEILING = END_MS - 1;
      const LATER = new Date('2100-02-01T12:00:00Z');
      const MONTHS = ['2041-02', MONTH, '2099-11', '2099-12'];
      const mid = MID.getTime();
      /** Valor e mês em que ele entra na soma; `null` é inválido, em todo mês. */
      const EDGES: [string, unknown, string | null][] = [
        ['meio do mês', mid, MONTH],
        ['fracionário', mid + 0.5, null],
        ['fracionário em dezembro de 2099', CEILING - 0.5, null],
        ['texto', String(mid), null],
        ['início de dezembro de 2099', Date.parse('2099-12-01T03:00:00Z'), '2099-12'],
        ['1 ms antes de dezembro de 2099', Date.parse('2099-12-01T03:00:00Z') - 1, '2099-11'],
        ['virada de 2100 em UTC + 1 ms', Date.UTC(2100, 0, 1) + 1, '2099-12'],
        ['teto - 1', CEILING - 1, '2099-12'],
        ['teto', CEILING, '2099-12'],
        ['teto + 1, o fim exato', END_MS, null],
        ['zero', 0, 'fora'],
        ['-1', -1, null],
      ];
      const TOP_UP = { ...PAYMENT, kind: 'top_up', planId: null, periodStartMs: null };

      /** Em cada mês: quanto entrou na soma e quantos inválidos saíram no aviso. */
      async function outcomes(read: (body: MonthlyReport) => number | null | undefined) {
        const bodies = await Promise.all(MONTHS.map((month) => report(LATER, month)));
        return bodies.map((body, index) => ({
          month: MONTHS[index],
          summed: read(body),
          invalid: body.warnings.find(({ code }) => code === 'invalid_document')?.count ?? 0,
        }));
      }
      const expected = (target: string | null, amount: number, unknown: number | null) =>
        MONTHS.map((month) => ({
          month,
          summed: target === null ? unknown : target === month ? amount : 0,
          invalid: target === null ? 1 : 0,
        }));

      it.each(EDGES)('data da recarga: %s', async (_, value, target) => {
        errors();
        await malformed('stripePayments/pi_a', TOP_UP, { paidAtMs: value });
        expect(await outcomes((body) => rowOf(body, 'top_ups').revenueBrlCents)).toEqual(
          expected(target, 3_000, null),
        );
      });

      it.each(EDGES)('início do período do mensal: %s', async (_, value, target) => {
        errors();
        await malformed('stripePayments/pi_a', PAYMENT, { periodStartMs: value });
        expect(await outcomes((body) => rowOf(body, 'plus').revenueBrlCents)).toEqual(
          expected(target, 3_000, null),
        );
      });

      it.each(EDGES)('data do pagamento, com início válido: %s', async (_, value, target) => {
        errors();
        await malformed('stripePayments/pi_a', PAYMENT, { paidAtMs: value });
        // O início do período manda no mês; a data do pagamento só precisa ser legível.
        expect(await outcomes((body) => rowOf(body, 'plus').revenueBrlCents)).toEqual(
          expected(target === null ? null : MONTH, 3_000, null),
        );
      });

      it.each(EDGES.filter(([, value, target]) => target === null || (value as number) >= mid))(
        'data da reversão: %s',
        async (_, value, target) => {
          errors();
          const paid = Date.parse('2041-01-10T12:00:00Z');
          const base = { ...PAYMENT, periodStartMs: paid, paidAtMs: paid };
          await malformed('stripePayments/pi_a', base, {
            reversal: { cause: 'refund', atMs: value },
          });
          expect(await outcomes((body) => rowOf(body, 'plus').revenueBrlCents)).toEqual(
            expected(target, -3_000, null),
          );
        },
      );

      it.each(
        EDGES.flatMap(([name, value, target]): typeof EDGES =>
          typeof value === 'number' && Number.isInteger(value)
            ? [
                [name, Timestamp.fromMillis(value), target],
                [`${name}, gravado como número`, value, null],
              ]
            : [[name, value, null]],
        ),
      )('data da imagem: %s', async (_, value, target) => {
        errors();
        await malformed('imageCosts/a', IMAGE, { createdAt: value, month: DEL });
        expect(await outcomes((body) => body.images?.free.count ?? 0)).toEqual(
          expected(target, 1, 0),
        );
      });

      const lastSecond = END_MS / 1000 - 1;
      it.each([
        ['teto + 1 ns', new Timestamp(lastSecond, 999_000_001), '2099-12'],
        ['teto + 1 µs', new Timestamp(lastSecond, 999_001_000), '2099-12'],
        ['último nanossegundo de 2099', new Timestamp(lastSecond, 999_999_999), '2099-12'],
        ['fim exato', new Timestamp(lastSecond + 1, 0), null],
        ['piso - 1 µs', new Timestamp(-1, 999_999_000), null],
        ['piso - 1 ns', new Timestamp(-1, 999_999_999), null],
        [
          'último microssegundo de março',
          new Timestamp(Date.parse('2041-04-01T03:00:00Z') / 1000 - 1, 999_999_000),
          MONTH,
        ],
      ])('data da imagem abaixo do milissegundo: %s', async (_, value, target) => {
        errors();
        await malformed('imageCosts/a', IMAGE, { createdAt: value, month: DEL });
        expect(await outcomes((body) => body.images?.free.count ?? 0)).toEqual(
          expected(target, 1, 0),
        );
      });

      it('imagem com data ilegível e mês gravado que não existe sai em todo mês', async () => {
        errors();
        await malformed('imageCosts/a', IMAGE, { createdAt: -1, month: 'março' });
        expect(await outcomes((body) => body.images?.free.count ?? 0)).toEqual(
          expected(null, 1, 0),
        );
      });
    });

    it('imagem com Timestamp muito no futuro é inválida, não some', async () => {
      errors();
      const future = Timestamp.fromDate(new Date('9999-12-31T00:00:00Z'));
      await malformed('imageCosts/ruim', IMAGE, { createdAt: future });
      expect((await report()).warnings).toEqual([{ code: 'invalid_document', count: 1 }]);
    });

    it.each([
      ['id sem dia', 'ruim', {}],
      ['dia que não existe', '2041-03-99_plus', {}],
      ['dia gravado diferente do id', '2041-03-10_plus', { day: Infinity }],
    ])('total do classificador com %s', async (_, id, change) => {
      const error = errors();
      const base = { planId: 'plus', costNanoUsd: 5, calls: 1, callsWithoutCost: 0 };
      await malformed(
        `${CLASSIFIER_COSTS}/${id}`,
        { ...base, month: MONTH },
        { ...base, ...change },
      );
      const body = await report();
      expect(rowOf(body, 'plus')).toMatchObject({ classifierNanoUsd: null, ...INCOMPLETE });
      expect(body.warnings).toEqual([{ code: 'invalid_document', count: 1 }]);
      expect(error.mock.calls).toEqual([
        ['reports.invalid_document', { collection: CLASSIFIER_COSTS, documentId: id }],
      ]);
    });

    it('pagamento sem a chave da reversão conta como não revertido', async () => {
      await malformed('stripePayments/pi_a', PAYMENT, { reversal: DEL });
      const body = await report();
      expect(rowOf(body, 'plus').revenueBrlCents).toBe(3_000);
      expect(body.warnings).toEqual([]);
    });

    it('intervalo ausente só afeta os meses que o pagamento poderia cobrir', async () => {
      const error = errors();
      const old = { ...PAYMENT, periodStartMs: Date.parse('2040-03-10T12:00:00Z') };
      await malformed('stripePayments/pi_a', old, { interval: DEL });
      expect((await report()).warnings).toEqual([]);
      expect(error).not.toHaveBeenCalled();
    });

    it('total do classificador com custo ilegível', async () => {
      const error = errors();
      await malformed(`${CLASSIFIER_COSTS}/2041-03-10_plus`, { planId: 'plus' }, { month: DEL });
      const body = await report();
      expect(rowOf(body, 'plus')).toMatchObject({ classifierNanoUsd: null, ...INCOMPLETE });
      expect(body.warnings).toEqual([{ code: 'invalid_document', count: 1 }]);
      expect(error).toHaveBeenCalledTimes(1);
    });

    it('conta os documentos de cada tipo', async () => {
      errors();
      for (const id of ['a', 'b']) {
        await malformed(`imageCosts/${id}`, IMAGE, { costNanoUsd: DEL });
        await malformed(`stripePayments/pi_${id}`, PAYMENT, { amountBrlCents: DEL });
      }
      expect((await report()).warnings).toEqual([
        { code: 'free_image_without_cost', count: 2 },
        { code: 'payment_without_amount', count: 2 },
      ]);
    });
  });

  describe('reserva ainda sem acerto: só informa, sem efeito na margem', () => {
    async function reservation(status: string, change: object = {}) {
      next += 1;
      await db.doc(`reservations/u_r${String(next)}`).set({
        planId: 'plus',
        status,
        worstCaseNanoUsd: 1_000_000_000,
        createdAt: Timestamp.fromDate(MID),
        ...change,
      });
    }

    beforeEach(async () => {
      await db.doc(`monthlyParameters/${MONTH}`).set(FULL);
      await recordingSinceBefore();
      await ledger('usage', 10, { planId: 'plus' });
    });

    it('open e pending_cost ficam fora do custo e a margem segue completa', async () => {
      const before = await report();
      await reservation('pending_cost');
      await reservation('open');
      const body = await report();
      expect(body.rows).toEqual(before.rows);
      expect(body.total).toEqual(before.total);
      expect(rowOf(body, 'plus')).toMatchObject({ usageNanoUsd: 10, marginIncomplete: false });
      expect(body.warnings).toEqual([{ code: 'usage_cost_pending', count: 2 }]);
    });

    it('reserva com data ilegível conta no aviso, para não sumir', async () => {
      await reservation('pending_cost', { createdAt: Infinity });
      expect((await report()).warnings).toEqual([{ code: 'usage_cost_pending', count: 1 }]);
    });

    it('acertada, liberada ou de outro mês não conta no aviso', async () => {
      await reservation('settled');
      await reservation('released');
      await reservation('pending_cost', {
        createdAt: Timestamp.fromDate(new Date('2041-02-10T12:00:00Z')),
      });
      expect((await report()).warnings).toEqual([]);
    });
  });

  it('no mês em que o registro começou, o custo anterior a ele falta: sem dado', async () => {
    await db.doc(`monthlyParameters/${MONTH}`).set(FULL);
    await classifier('2041-03-10', 'plus', 5);
    const body = await report();
    expect(rowOf(body, 'plus')).toMatchObject({
      classifierNanoUsd: null,
      freeImageNanoUsd: null,
      totalCostNanoUsd: null,
      marginBrlCents: null,
      marginIncomplete: true,
    });
    expect(rowOf(body, 'top_ups').marginIncomplete).toBe(false);
    expect(body.warnings).toEqual([{ code: 'cost_partially_recorded', count: null }]);
  });

  it('pagamento sem início do período conta pela data do pagamento, em todas as parcelas', async () => {
    await pay('ano', {
      planId: 'pro',
      interval: 'year',
      periodStartMs: null,
      paidAtMs: Date.parse('2040-04-15T12:00:00Z'),
      amountBrlCents: 90_000,
    });
    expect(rowOf(await report(), 'pro').revenueBrlCents).toBe(7_500);
  });

  it('assinatura sem plano gravado fica em "sem plano", sem sumir da receita', async () => {
    await pay('a', { planId: null });
    expect(rowOf(await report(), 'no_plan').revenueBrlCents).toBe(3_000);
  });

  it('avisa o que deixa o mês incompleto', async () => {
    await classifier('2041-03-10', 'plus', 5, 1);
    await recordImageCost(db, {
      planId: 'free',
      costNanoUsd: null,
      paidBy: 'product',
      model: 'm',
      reconcilable: true,
      now: new Date('2041-03-05T12:00:00Z'),
    });
    await pay('a', { amountBrlCents: null });
    const body = await report(MID);
    expect(body.recordingStartedAt).toBe('2041-03-05T12:00:00.000Z');
    expect(body.images?.free).toEqual({ count: 1, withoutCost: 1, costNanoUsd: 0 });
    expect(body.warnings).toEqual([
      { code: 'month_in_progress', count: null },
      { code: 'cost_partially_recorded', count: null },
      { code: 'classifier_cost_estimated', count: 1 },
      { code: 'free_image_without_cost', count: 1 },
      { code: 'payment_without_amount', count: 1 },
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

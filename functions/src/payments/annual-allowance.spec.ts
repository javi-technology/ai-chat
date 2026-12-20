import express from 'express';
import request from 'supertest';
import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { readWallet } from '../billing/credits';
import { addMonths } from '../billing/lots';
import { walletLots } from '../billing/wallet';
import { saoPauloDate } from '../billing/period';
import { CONTENTION_TIMEOUT_MS, seedConversionRate, testDb, testUid } from '../testing/firestore';
import {
  TEST_PRICES,
  fakeEvent,
  fakeGateway,
  fakeInvoice,
  fakeSubscription,
  seedPaidPlans,
  seedProfile,
} from '../testing/stripe';
import { billingAccountRef, reviewAccount } from './accounts';
import { processStripeEvent } from './webhook';
import { adminRoutes } from './admin-routes';
import { errorHandler } from '../errors';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';

const db = testDb();
const T0 = 1_798_000_000; // segundos
const YEAR = 365 * 86_400;
const HOUR = 3_600_000;
const PLUS = 5_000_000_000; // 5.000 pontos com fator 1000

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
  await seedPaidPlans(db);
});

/** Assinante anual do Plus pago em T0 pela fatura `in_<uid>`. */
async function annualSubscriber(status = 'active') {
  const uid = testUid();
  const sub = `sub_${uid}`;
  await seedProfile(db, uid);
  const gateway = fakeGateway();
  const priceId = TEST_PRICES.plus.year;
  gateway.subscriptions.set(
    sub,
    fakeSubscription({ id: sub, uid, priceId, start: T0, end: T0 + YEAR, status }),
  );
  const invoice = fakeInvoice({
    id: `in_${uid}`,
    subscription: sub,
    uid,
    priceId,
    start: T0,
    end: T0 + YEAR,
  });
  await processStripeEvent(
    { db, gateway, now: () => new Date(T0 * 1000) },
    fakeEvent(`evt_${uid}`, 'invoice.paid', T0, invoice),
  );
  return { uid, sub, gateway };
}

function monthStart(k: number): number {
  return addMonths(T0 * 1000, k);
}

async function entry(uid: string, sub: string, k: number) {
  const periodId = `${sub}-${saoPauloDate(monthStart(k))}`;
  return db.doc(`users/${uid}/ledger/allowance-${periodId}_allowance`).get();
}

describe('franquia do plano anual, mês a mês, sob demanda (#10, #111)', () => {
  it('o invoice.paid credita só o primeiro mês e agenda a revisão para o início do segundo', async () => {
    const { uid, sub } = await annualSubscriber();

    expect((await entry(uid, sub, 0)).get('amountMicropoints')).toBe(PLUS);
    expect((await entry(uid, sub, 1)).exists).toBe(false);
    const account = (await billingAccountRef(db, uid).get()).data();
    expect(account?.['annualCycle']).toMatchObject({
      subscriptionId: sub,
      invoiceId: `in_${uid}`,
      planId: 'plus',
    });
    expect(account?.['reviewAt']).toEqual(Timestamp.fromMillis(monthStart(1)));
  });

  it('a revisão sob demanda credita o mês vigente uma vez, rastreável pela fatura anual, e agenda o próximo', async () => {
    const { uid, sub, gateway } = await annualSubscriber();
    const at = new Date(monthStart(1) + HOUR);

    await reviewAccount({ db, gateway }, uid, at);
    await reviewAccount({ db, gateway }, uid, at);

    const month1 = await entry(uid, sub, 1);
    expect(month1.data()).toMatchObject({
      amountMicropoints: PLUS,
      lotId: `${sub}-${saoPauloDate(monthStart(1))}`,
      gatewayEventId: `evt_${uid}`,
      gatewayObjectId: `in_${uid}`,
    });
    expect((await billingAccountRef(db, uid).get()).get('reviewAt')).toEqual(
      Timestamp.fromMillis(monthStart(2)),
    );
  });

  it('quem volta depois de meses recebe, em ordem, os meses já iniciados, cada um como se tivesse entrado no início dele (validade e teto de 2×)', async () => {
    const { uid, sub, gateway } = await annualSubscriber();

    await reviewAccount({ db, gateway }, uid, new Date(monthStart(3) + HOUR));

    const months = await Promise.all([1, 2, 3].map((k) => entry(uid, sub, k)));
    // No início do mês 2, os meses 0 e 1 enchem o teto (2×) e o mês 2 entra
    // zerado; no início do mês 3 o mês 0 vence e o mês 3 entra inteiro.
    expect(months.map((m) => m.get('amountMicropoints') as unknown)).toEqual([PLUS, 0, PLUS]);
    expect(months[0]?.get('lotExpiresAt')).toEqual(
      Timestamp.fromMillis(addMonths(monthStart(1), 3)),
    );
    expect(months[2]?.get('lotExpiresAt')).toEqual(
      Timestamp.fromMillis(addMonths(monthStart(3), 3)),
    );
    const wallet = await readWallet(db, uid);
    expect(wallet.franchiseMicropoints).toBe(2 * PLUS);
    expect((await billingAccountRef(db, uid).get()).get('reviewAt')).toEqual(
      Timestamp.fromMillis(monthStart(4)),
    );
  });

  it('quem volta depois do vencimento do último pacote não fica com pacote vencido na carteira', async () => {
    const { uid, sub, gateway } = await annualSubscriber();
    const at = addMonths(T0 * 1000, 14) + HOUR;

    await reviewAccount({ db, gateway }, uid, new Date(at));

    expect((await entry(uid, sub, 10)).get('amountMicropoints')).toBe(PLUS);
    const wallet = await readWallet(db, uid);
    expect(walletLots(wallet).filter((lot) => (lot.expiresAtMs ?? Infinity) <= at)).toEqual([]);
    expect(wallet.franchiseMicropoints).toBe(0);
    const expirations = await db
      .collection(`users/${uid}/ledger`)
      .where('type', '==', 'expiration')
      .get();
    expect(expirations.size).toBeGreaterThan(0);
  });

  // Três revisões no mesmo instante disputam a carteira de propósito.
  it(
    'requisições concorrentes concedem cada mês uma vez só',
    { timeout: CONTENTION_TIMEOUT_MS },
    async () => {
      const { uid, sub, gateway } = await annualSubscriber();
      const at = new Date(monthStart(2) + HOUR);

      await Promise.all([1, 2, 3].map(() => reviewAccount({ db, gateway }, uid, at)));

      const ledger = await db
        .collection(`users/${uid}/ledger`)
        .where('type', '==', 'allowance')
        .get();
      expect(ledger.docs.map((d) => d.id).sort()).toEqual(
        [0, 1, 2].map((k) => `allowance-${sub}-${saoPauloDate(monthStart(k))}_allowance`).sort(),
      );
      expect((await db.doc(`wallets/${uid}`).get()).get('franchiseMicropoints')).toBe(2 * PLUS);
    },
  );

  it('falha transitória na concessão do mês não perde o mês: a requisição seguinte credita', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const { uid, sub, gateway } = await annualSubscriber();
    const at = new Date(monthStart(1) + HOUR);
    const plus = (await db.doc('plans/plus').get()).data();
    await db.doc('plans/plus').set({ invalido: true });

    await reviewAccount({ db, gateway }, uid, at);
    expect((await entry(uid, sub, 1)).exists).toBe(false);
    expect(error).toHaveBeenCalledWith('billing.review_failed', expect.objectContaining({ uid }));

    await db.doc('plans/plus').set(plus ?? {});
    await reviewAccount({ db, gateway }, uid, at);

    expect((await entry(uid, sub, 1)).get('amountMicropoints')).toBe(PLUS);
    error.mockRestore();
  });

  it('no último mês não agenda mais revisão pelo anual', async () => {
    const { uid, gateway } = await annualSubscriber();

    await reviewAccount({ db, gateway }, uid, new Date(monthStart(11) + HOUR));

    expect((await billingAccountRef(db, uid).get()).get('reviewAt')).toBeNull();
  });

  it('assinatura que deixou de valer não recebe os meses seguintes', async () => {
    const { uid, sub, gateway } = await annualSubscriber();
    await processStripeEvent(
      { db, gateway, now: () => new Date(T0 * 1000 + HOUR) },
      fakeEvent(
        `evt_del_${uid}`,
        'customer.subscription.deleted',
        T0 + 3600,
        fakeSubscription({
          id: sub,
          uid,
          priceId: TEST_PRICES.plus.year,
          start: T0,
          end: T0 + YEAR,
          status: 'canceled',
        }),
      ),
    );

    await reviewAccount({ db, gateway }, uid, new Date(monthStart(1) + HOUR));

    expect((await entry(uid, sub, 1)).exists).toBe(false);
  });

  it('o evento que encerra a assinatura concede antes os meses já iniciados, mesmo sem o usuário abrir o app', async () => {
    const { uid, sub, gateway } = await annualSubscriber();
    const deletedAt = monthStart(2) + HOUR;
    await processStripeEvent(
      { db, gateway, now: () => new Date(deletedAt) },
      fakeEvent(
        `evt_del_${uid}`,
        'customer.subscription.deleted',
        Math.floor(deletedAt / 1000),
        fakeSubscription({
          id: sub,
          uid,
          priceId: TEST_PRICES.plus.year,
          start: T0,
          end: T0 + YEAR,
          status: 'canceled',
        }),
      ),
    );

    await reviewAccount({ db, gateway }, uid, new Date(monthStart(5) + HOUR));

    expect((await entry(uid, sub, 1)).exists).toBe(true);
    expect((await entry(uid, sub, 2)).exists).toBe(true);
    expect((await entry(uid, sub, 3)).exists).toBe(false);
  });

  /** Concessão ou revogação do plano pelo suporte em `at`. */
  async function grantPlan(uid: string, planId: 'pro' | null, at: number) {
    const server = express();
    server.use(express.json());
    server.use(
      adminRoutes({
        db,
        verifyIdToken: fakeVerifyIdToken,
        now: () => new Date(at),
        gateway: fakeGateway(),
      }),
    );
    server.use(errorHandler);
    const response = await request(server)
      .post('/admin/grants/plan')
      .set('Authorization', `Bearer ${fakeIdToken({ uid: 'staff-1', role: 'support' })}`)
      .send({ uid, planId, endsAt: null, reason: 'teste', requestId: crypto.randomUUID() });
    expect(response.status).toBe(200);
  }

  it.each([
    ['a consulta vem antes da revogação', true],
    ['a revogação vem antes da consulta', false],
  ])(
    'mês iniciado com concessão manual vigente segue a concessão, mesmo que %s',
    async (_label, reviewFirst) => {
      const { uid, sub, gateway } = await annualSubscriber();
      await grantPlan(uid, 'pro', T0 * 1000 + HOUR);
      const at = monthStart(1) + HOUR;

      if (reviewFirst) await reviewAccount({ db, gateway }, uid, new Date(at));
      await grantPlan(uid, null, at + HOUR);
      await reviewAccount({ db, gateway }, uid, new Date(at + 2 * HOUR));

      expect((await entry(uid, sub, 1)).exists).toBe(false);
      expect((await readWallet(db, uid)).franchiseMicropoints).toBe(PLUS);
    },
  );

  it('conta excluída não recebe mês do anual nem ganha carteira nova', async () => {
    const { uid, sub, gateway } = await annualSubscriber();
    await db.doc(`users/${uid}`).delete();
    await db.doc(`wallets/${uid}`).delete();

    await processStripeEvent(
      { db, gateway, now: () => new Date(monthStart(2) + HOUR) },
      fakeEvent(
        `evt_upd_${uid}`,
        'customer.subscription.updated',
        Math.floor((monthStart(2) + HOUR) / 1000),
        fakeSubscription({
          id: sub,
          uid,
          priceId: TEST_PRICES.plus.year,
          start: T0,
          end: T0 + YEAR,
        }),
      ),
    );

    expect((await entry(uid, sub, 1)).exists).toBe(false);
    expect((await db.doc(`wallets/${uid}`).get()).exists).toBe(false);
  });
});

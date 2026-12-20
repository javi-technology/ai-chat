import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { addMonths } from '../billing/lots';
import { saoPauloDate } from '../billing/period';
import { seedConversionRate, testDb, testUid } from '../testing/firestore';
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

  it('quem volta depois de meses recebe, em ordem, os meses já iniciados, com validade contada do início de cada mês e o teto de 2×', async () => {
    const { uid, sub, gateway } = await annualSubscriber();

    await reviewAccount({ db, gateway }, uid, new Date(monthStart(3) + HOUR));

    const months = await Promise.all([1, 2, 3].map((k) => entry(uid, sub, k)));
    // O mês 0 venceu no início do mês 3; os meses 1 e 2 enchem o teto (2×) e o
    // mês 3 entra zerado, como se cada mês tivesse sido concedido no início.
    expect(months.map((m) => m.get('amountMicropoints') as unknown)).toEqual([PLUS, PLUS, 0]);
    expect(months[0]?.get('lotExpiresAt')).toEqual(
      Timestamp.fromMillis(addMonths(monthStart(1), 3)),
    );
    expect(months[1]?.get('lotExpiresAt')).toEqual(
      Timestamp.fromMillis(addMonths(monthStart(2), 3)),
    );
    expect((await billingAccountRef(db, uid).get()).get('reviewAt')).toEqual(
      Timestamp.fromMillis(monthStart(4)),
    );
  });

  it('requisições concorrentes concedem cada mês uma vez só', async () => {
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
  });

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
});

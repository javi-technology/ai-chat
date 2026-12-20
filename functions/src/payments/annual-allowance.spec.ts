import { Timestamp } from 'firebase-admin/firestore';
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
import { billingAccountRef, reviewDueAccounts } from './accounts';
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

describe('franquia do plano anual, mês a mês (#10)', () => {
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

  it('a revisão credita o mês vigente uma vez, rastreável pela fatura anual, e agenda o próximo', async () => {
    const { uid, sub, gateway } = await annualSubscriber();
    const at = new Date(monthStart(1) + HOUR);

    await reviewDueAccounts({ db, gateway }, at);
    await reviewDueAccounts({ db, gateway }, at);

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

  it('falha transitória na concessão do mês não perde o mês: a rodada seguinte credita', async () => {
    const { uid, sub, gateway } = await annualSubscriber();
    const at = new Date(monthStart(1) + HOUR);
    const plus = (await db.doc('plans/plus').get()).data();
    await db.doc('plans/plus').set({ invalido: true });

    await reviewDueAccounts({ db, gateway }, at);
    expect((await entry(uid, sub, 1)).exists).toBe(false);

    await db.doc('plans/plus').set(plus ?? {});
    await reviewDueAccounts({ db, gateway }, at);

    expect((await entry(uid, sub, 1)).get('amountMicropoints')).toBe(PLUS);
  });

  it('no último mês não agenda mais revisão pelo anual', async () => {
    const { uid, gateway } = await annualSubscriber();

    await reviewDueAccounts({ db, gateway }, new Date(monthStart(11) + HOUR));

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

    await reviewDueAccounts({ db, gateway }, new Date(monthStart(1) + HOUR));

    expect((await entry(uid, sub, 1)).exists).toBe(false);
  });
});

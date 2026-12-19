import { ledgerSum, seedConversionRate, testDb, testUid } from '../testing/firestore';
import {
  TEST_PRICES,
  fakeEvent,
  fakeGateway,
  fakeInvoice,
  fakeSubscription,
  fakeTopUpSession,
  seedPaidPlans,
  seedProfile,
} from '../testing/stripe';
import { billingAccountRef } from './accounts';
import { processStripeEvent } from './webhook';

const db = testDb();
const T0 = 1_798_000_000; // 2026-12-23T... em segundos
const PLUS = 5_000_000_000; // 5.000 pontos com fator 1000

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
  await seedPaidPlans(db);
});

async function planOf(uid: string) {
  return (await db.doc(`users/${uid}`).get()).get('planId') as string | undefined;
}

function deps(gateway = fakeGateway()) {
  return { db, gateway, now: () => new Date(T0 * 1000) };
}

describe('processStripeEvent', () => {
  it('invoice.paid do mensal aplica o plano e credita o pacote do ciclo, rastreável pela fatura', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const gateway = fakeGateway();
    gateway.subscriptions.set('sub_1', fakeSubscription({ uid, start: T0 }));

    const outcome = await processStripeEvent(
      deps(gateway),
      fakeEvent('evt_paid', 'invoice.paid', T0, fakeInvoice({ uid, start: T0 })),
    );

    expect(outcome).toBe('processed');
    expect(await planOf(uid)).toBe('plus');
    const periodId = 'sub_1-2026-12-23';
    const entry = await db.doc(`users/${uid}/ledger/allowance-${periodId}_allowance`).get();
    expect(entry.data()).toMatchObject({
      amountMicropoints: PLUS,
      gatewayEventId: 'evt_paid',
      gatewayObjectId: 'in_1',
    });
  });

  it('replay: o mesmo evento entregue de novo não credita outra vez', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const gateway = fakeGateway();
    gateway.subscriptions.set('sub_1', fakeSubscription({ uid, start: T0 }));
    const event = fakeEvent('evt_replay', 'invoice.paid', T0, fakeInvoice({ uid, start: T0 }));

    await processStripeEvent(deps(gateway), event);
    await expect(processStripeEvent(deps(gateway), event)).resolves.toBe('duplicate');

    expect(await ledgerSum(db, uid)).toBe(PLUS);
    expect((await db.doc('stripeEvents/evt_replay').get()).data()).toMatchObject({
      type: 'invoice.paid',
      created: T0,
      outcome: 'processed',
    });
  });

  it('o mesmo ciclo pago por dois eventos diferentes credita uma vez só', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const gateway = fakeGateway();
    gateway.subscriptions.set('sub_1', fakeSubscription({ uid, start: T0 }));
    const invoice = fakeInvoice({ uid, start: T0 });

    await processStripeEvent(deps(gateway), fakeEvent('evt_a', 'invoice.paid', T0, invoice));
    await processStripeEvent(deps(gateway), fakeEvent('evt_b', 'invoice.paid', T0 + 1, invoice));

    expect(await ledgerSum(db, uid)).toBe(PLUS);
  });

  it('fora de ordem: customer.subscription.created atrasado não desfaz o updated mais novo', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const updated = fakeSubscription({ uid, start: T0, priceId: TEST_PRICES.pro.month });
    const created = fakeSubscription({ uid, start: T0, status: 'incomplete' });

    await processStripeEvent(
      deps(),
      fakeEvent('evt_upd', 'customer.subscription.updated', T0 + 10, updated),
    );
    await expect(
      processStripeEvent(
        deps(),
        fakeEvent('evt_new', 'customer.subscription.created', T0, created),
      ),
    ).resolves.toBe('processed');

    expect(await planOf(uid)).toBe('pro');
    expect((await billingAccountRef(db, uid).get()).get('stripe.status')).toBe('active');
    expect((await db.doc('stripeEvents/evt_new').get()).get('outcome')).toBe('stale');
  });

  it('fora de ordem: a fatura paga antes do checkout já dá o plano e o crédito', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const gateway = fakeGateway();
    const subscription = fakeSubscription({ uid, start: T0 });
    gateway.subscriptions.set('sub_1', subscription);

    await processStripeEvent(
      deps(gateway),
      fakeEvent('evt_inv', 'invoice.paid', T0 + 2, fakeInvoice({ uid, start: T0 })),
    );
    await processStripeEvent(
      deps(gateway),
      fakeEvent('evt_cs', 'checkout.session.completed', T0, {
        id: 'cs_1',
        object: 'checkout.session',
        mode: 'subscription',
        client_reference_id: uid,
        subscription: 'sub_1',
      }),
    );

    expect(await planOf(uid)).toBe('plus');
    expect(await ledgerSum(db, uid)).toBe(PLUS);
  });

  it('invoice.payment_failed põe em carência sem tirar o plano', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const gateway = fakeGateway();
    gateway.subscriptions.set('sub_1', fakeSubscription({ uid, start: T0, status: 'past_due' }));

    await processStripeEvent(
      deps(gateway),
      fakeEvent('evt_fail', 'invoice.payment_failed', T0, fakeInvoice({ uid, start: T0 })),
    );

    expect(await planOf(uid)).toBe('plus');
    expect((await billingAccountRef(db, uid).get()).get('stripe.pastDueSinceMs')).toBe(T0 * 1000);
    expect(await ledgerSum(db, uid)).toBe(0);
  });

  it('customer.subscription.deleted devolve o usuário ao Free', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await processStripeEvent(
      deps(),
      fakeEvent('evt_c', 'customer.subscription.created', T0, fakeSubscription({ uid, start: T0 })),
    );
    await processStripeEvent(
      deps(),
      fakeEvent(
        'evt_d',
        'customer.subscription.deleted',
        T0 + 100,
        fakeSubscription({ uid, start: T0, status: 'canceled' }),
      ),
    );
    expect(await planOf(uid)).toBe('free');
  });

  it('sem uid nos metadados, acha o usuário pelo cliente da Stripe', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await db.doc('stripeCustomers/cus_lookup').set({ uid });

    await processStripeEvent(
      deps(),
      fakeEvent(
        'evt_lookup',
        'customer.subscription.updated',
        T0,
        fakeSubscription({ uid: null, customer: 'cus_lookup', start: T0 }),
      ),
    );

    expect(await planOf(uid)).toBe('plus');
  });

  it('evento de tipo não tratado é registrado como ignorado', async () => {
    await expect(
      processStripeEvent(deps(), fakeEvent('evt_other', 'customer.created', T0, {})),
    ).resolves.toBe('ignored');
    expect((await db.doc('stripeEvents/evt_other').get()).get('outcome')).toBe('ignored');
  });
});

describe('recarga paga (#10)', () => {
  const POINTS_2500 = 2500 * 40 * 10_000; // R$ 25,00 × 40 pontos/R$

  beforeEach(async () => {
    await db.doc('conversionRates/rate-brl-40').set({ pointsPerUsd: 1000, pointsPerBrl: 40 });
  });

  async function topUpEntry(uid: string, session: string) {
    return db.doc(`users/${uid}/ledger/topup-${session}_top_up`).get();
  }

  it('cartão: checkout.session.completed pago credita a recarga pelo fator do checkout', async () => {
    const uid = testUid();
    const session = fakeTopUpSession({ id: `cs_${uid}`, uid });

    const outcome = await processStripeEvent(
      deps(),
      fakeEvent(`evt_c_${uid}`, 'checkout.session.completed', T0, session),
    );

    expect(outcome).toBe('processed');
    expect((await topUpEntry(uid, `cs_${uid}`)).data()).toMatchObject({
      source: 'stripe',
      amountMicropoints: POINTS_2500,
      amountBrlCents: 2500,
      conversionRateId: 'rate-brl-40',
      gatewayEventId: `evt_c_${uid}`,
      gatewayObjectId: `cs_${uid}`,
    });
  });

  it('Pix: o checkout concluído sem pagamento não credita; o async_payment_succeeded credita uma vez', async () => {
    const uid = testUid();
    const id = `cs_${uid}`;

    await processStripeEvent(
      deps(),
      fakeEvent(
        `evt_c_${uid}`,
        'checkout.session.completed',
        T0,
        fakeTopUpSession({ id, uid, paymentStatus: 'unpaid' }),
      ),
    );
    expect(await ledgerSum(db, uid)).toBe(0);

    const paid = fakeTopUpSession({ id, uid });
    await processStripeEvent(
      deps(),
      fakeEvent(`evt_p_${uid}`, 'checkout.session.async_payment_succeeded', T0 + 60, paid),
    );
    await processStripeEvent(
      deps(),
      fakeEvent(`evt_p2_${uid}`, 'checkout.session.async_payment_succeeded', T0 + 61, paid),
    );

    expect(await ledgerSum(db, uid)).toBe(POINTS_2500);
  });

  it('sessão sem a versão do fator ou de outra moeda é ignorada', async () => {
    const uid = testUid();
    const noRate = fakeTopUpSession({ id: `cs_a_${uid}`, uid, conversionRateId: null });
    const usd = { ...fakeTopUpSession({ id: `cs_b_${uid}`, uid }), currency: 'usd' };

    for (const [i, session] of [noRate, usd].entries()) {
      await expect(
        processStripeEvent(
          deps(),
          fakeEvent(`evt_${String(i)}_${uid}`, 'checkout.session.completed', T0, session),
        ),
      ).resolves.toBe('ignored');
    }
    expect(await ledgerSum(db, uid)).toBe(0);
  });

  it('fator indisponível falha sem registrar o evento, para a Stripe reenviar', async () => {
    const uid = testUid();
    const session = fakeTopUpSession({ id: `cs_${uid}`, uid, conversionRateId: 'nao-existe' });
    const event = fakeEvent(`evt_r_${uid}`, 'checkout.session.completed', T0, session);

    await expect(processStripeEvent(deps(), event)).rejects.toMatchObject({
      code: 'TOP_UP_RATE_UNAVAILABLE',
    });
    expect((await db.doc(`stripeEvents/evt_r_${uid}`).get()).exists).toBe(false);
  });
});

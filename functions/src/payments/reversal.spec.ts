import { readWallet } from '../billing/credits';
import { ledgerSum, seedConversionRate, testDb, testUid } from '../testing/firestore';
import {
  fakeCharge,
  fakeDispute,
  fakeEvent,
  fakeGateway,
  fakeInvoice,
  fakeSubscription,
  fakeTopUpSession,
  seedPaidPlans,
  seedProfile,
  type FakeGateway,
} from '../testing/stripe';
import { billingAccountRef } from './accounts';
import { processStripeEvent } from './webhook';

const db = testDb();
const T0 = 1_798_000_000; // segundos
const PLUS = 5_000_000_000; // 5.000 pontos com fator 1000
const TOP_UP = 2500 * 40 * 10_000; // R$ 25,00 × 40 pontos/R$

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
  await db.doc('conversionRates/rate-brl-40').set({ pointsPerUsd: 1000, pointsPerBrl: 40 });
  await seedPaidPlans(db);
});

function send(gateway: FakeGateway, id: string, type: string, object: unknown, created = T0) {
  return processStripeEvent(
    { db, gateway, now: () => new Date(created * 1000) },
    fakeEvent(id, type, created, object),
  );
}

/** Assinante do Plus mensal com a primeira fatura paga por `pi_<uid>`. */
async function subscriber() {
  const uid = testUid();
  const sub = `sub_${uid}`;
  await seedProfile(db, uid);
  const gateway = fakeGateway();
  gateway.subscriptions.set(sub, fakeSubscription({ id: sub, uid, start: T0 }));
  gateway.invoicePayments.set(`in_${uid}`, `pi_${uid}`);
  await send(
    gateway,
    `evt_paid_${uid}`,
    'invoice.paid',
    fakeInvoice({ id: `in_${uid}`, subscription: sub, uid, start: T0, paidAt: T0 }),
  );
  return { uid, sub, gateway };
}

async function topUp(gateway: FakeGateway, uid: string) {
  await send(
    gateway,
    `evt_topup_${uid}`,
    'checkout.session.completed',
    fakeTopUpSession({ id: `cs_${uid}`, uid, paymentIntent: `pi_top_${uid}` }),
  );
}

async function planOf(uid: string) {
  return (await db.doc(`users/${uid}`).get()).get('planId') as string | undefined;
}

describe('registro das cobranças (#10)', () => {
  it('a fatura paga e a recarga paga ficam em stripePayments/{pagamento}', async () => {
    const { uid, sub, gateway } = await subscriber();
    await topUp(gateway, uid);

    expect((await db.doc(`stripePayments/pi_${uid}`).get()).data()).toMatchObject({
      uid,
      kind: 'subscription',
      objectId: `in_${uid}`,
      subscriptionId: sub,
      firstCharge: true,
      paidAtMs: T0 * 1000,
      amountBrlCents: 3000,
      reversal: null,
    });
    expect((await db.doc(`stripePayments/pi_top_${uid}`).get()).data()).toMatchObject({
      uid,
      kind: 'top_up',
      objectId: `cs_${uid}`,
      firstCharge: true,
      amountBrlCents: 2500,
    });
  });
});

describe('reembolso e contestação pela Stripe (#10)', () => {
  it('reembolso da assinatura: cancela na Stripe, vai para o Free e retira o pacote daquela cobrança', async () => {
    const { uid, sub, gateway } = await subscriber();
    expect(await ledgerSum(db, uid)).toBe(PLUS);

    const outcome = await send(
      gateway,
      `evt_ref_${uid}`,
      'charge.refunded',
      fakeCharge(`pi_${uid}`),
      T0 + 3600,
    );

    expect(outcome).toBe('processed');
    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', sub]);
    expect(await planOf(uid)).toBe('free');
    expect((await billingAccountRef(db, uid).get()).get('stripe.status')).toBe('canceled');
    expect(await ledgerSum(db, uid)).toBe(0);
    const reversal = await db.doc(`users/${uid}/ledger/reversal-pi_${uid}_payment_reversal`).get();
    expect(reversal.data()).toMatchObject({
      source: 'refund',
      gatewayEventId: `evt_ref_${uid}`,
      gatewayObjectId: `pi_${uid}`,
    });
    expect((await db.doc(`stripePayments/pi_${uid}`).get()).get('reversal')).toMatchObject({
      cause: 'refund',
      eventId: `evt_ref_${uid}`,
    });
  });

  it('a contestação depois do reembolso da mesma cobrança não reverte de novo', async () => {
    const { uid, gateway } = await subscriber();
    await send(gateway, `evt_ref_${uid}`, 'charge.refunded', fakeCharge(`pi_${uid}`));

    await send(gateway, `evt_dp_${uid}`, 'charge.dispute.created', fakeDispute(`pi_${uid}`));

    expect(await ledgerSum(db, uid)).toBe(0);
    expect((await db.doc(`stripePayments/pi_${uid}`).get()).get('reversal.cause')).toBe('refund');
  });

  it('reembolso da recarga: retira a recarga e não mexe na assinatura', async () => {
    const { uid, gateway } = await subscriber();
    await topUp(gateway, uid);

    await send(gateway, `evt_ref_${uid}`, 'charge.refunded', fakeCharge(`pi_top_${uid}`));

    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 0 });
    expect(await ledgerSum(db, uid)).toBe(PLUS);
    expect(await planOf(uid)).toBe('plus');
    expect(gateway.calls.map(([name]) => name)).not.toContain('cancelSubscriptionNow');
  });

  it('contestação da recarga: retira a recarga e rebaixa para o Free, cancelando a assinatura', async () => {
    const { uid, sub, gateway } = await subscriber();
    await topUp(gateway, uid);

    await send(gateway, `evt_dp_${uid}`, 'charge.dispute.created', fakeDispute(`pi_top_${uid}`));

    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 0 });
    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', sub]);
    expect(await planOf(uid)).toBe('free');
    expect(await ledgerSum(db, uid)).toBe(PLUS + TOP_UP - TOP_UP);
  });

  it('reembolso parcial e pagamento desconhecido são ignorados', async () => {
    const { uid, gateway } = await subscriber();

    await expect(
      send(gateway, `evt_p_${uid}`, 'charge.refunded', fakeCharge(`pi_${uid}`, false)),
    ).resolves.toBe('ignored');
    await expect(
      send(gateway, `evt_u_${uid}`, 'charge.refunded', fakeCharge(`pi_desconhecido_${uid}`)),
    ).resolves.toBe('ignored');

    expect(await ledgerSum(db, uid)).toBe(PLUS);
    expect(await planOf(uid)).toBe('plus');
  });
});

describe('reversão antes do registro do pagamento (fora de ordem, #10)', () => {
  it('cobrança do app: falha para a Stripe reenviar, sem gravar o evento; o reenvio reverte', async () => {
    const uid = testUid();
    const sub = `sub_${uid}`;
    await seedProfile(db, uid);
    const gateway = fakeGateway();
    gateway.subscriptions.set(sub, fakeSubscription({ id: sub, uid, start: T0 }));
    gateway.invoicePayments.set(`in_${uid}`, `pi_${uid}`);
    gateway.paymentOwners.set(`pi_${uid}`, { customerId: null, uid });
    const dispute = fakeDispute(`pi_${uid}`);

    await expect(
      send(gateway, `evt_dp_${uid}`, 'charge.dispute.created', dispute),
    ).rejects.toMatchObject({
      status: 503,
      code: 'PAYMENT_NOT_RECORDED',
    });
    expect((await db.doc(`stripeEvents/evt_dp_${uid}`).get()).exists).toBe(false);

    await send(
      gateway,
      `evt_paid_${uid}`,
      'invoice.paid',
      fakeInvoice({ id: `in_${uid}`, subscription: sub, uid, start: T0, paidAt: T0 }),
    );
    await expect(send(gateway, `evt_dp_${uid}`, 'charge.dispute.created', dispute)).resolves.toBe(
      'processed',
    );
    expect(await planOf(uid)).toBe('free');
  });

  it('cliente conhecido do app (stripeCustomers) também é reenviado', async () => {
    const uid = testUid();
    await db.doc(`stripeCustomers/cus_${uid}`).set({ uid });
    const gateway = fakeGateway();
    gateway.paymentOwners.set(`pi_${uid}`, { customerId: `cus_${uid}`, uid: null });

    await expect(
      send(gateway, `evt_r_${uid}`, 'charge.refunded', fakeCharge(`pi_${uid}`)),
    ).rejects.toMatchObject({ code: 'PAYMENT_NOT_RECORDED' });
  });
});

describe('contestação com outra assinatura vigente (#10)', () => {
  it('disputa sobre sub_1 com sub_2 ativa: cancela as duas e vai para o Free', async () => {
    const { uid, sub, gateway } = await subscriber();
    const sub2 = `${sub}_2`;
    await send(
      gateway,
      `evt_sub2_${uid}`,
      'customer.subscription.created',
      fakeSubscription({ id: sub2, uid, start: T0 + 60 }),
      T0 + 60,
    );

    await send(
      gateway,
      `evt_dp_${uid}`,
      'charge.dispute.created',
      fakeDispute(`pi_${uid}`),
      T0 + 120,
    );

    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', sub]);
    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', sub2]);
    expect(await planOf(uid)).toBe('free');
  });
});

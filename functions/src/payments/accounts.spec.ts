import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { testDb, testUid } from '../testing/firestore';
import { fakeGateway } from '../testing/stripe';
import { GRACE_PERIOD_MS } from './entitlement';
import { billingAccountRef, reviewAccount, syncSubscription, updateAccount } from './accounts';
import type { SubscriptionSnapshot } from './stripe-mapper';

const db = testDb();
const DAY = 86_400_000;
const T0 = 1_798_000_000; // segundos (created da Stripe)

async function seedProfile(uid: string, planId?: string) {
  await db.doc(`users/${uid}`).set({
    termsVersion: 'v1',
    privacyVersion: 'v1',
    termsAcceptedAt: Timestamp.now(),
    ...(planId ? { planId } : {}),
  });
}

function snapshot(
  uid: string,
  overrides: Partial<SubscriptionSnapshot> = {},
): SubscriptionSnapshot {
  return {
    uid,
    customerId: 'cus_1',
    subscriptionId: 'sub_1',
    status: 'active',
    planId: 'plus',
    interval: 'month',
    currentPeriodStartMs: T0 * 1000,
    currentPeriodEndMs: T0 * 1000 + 30 * DAY,
    cancelAtPeriodEnd: false,
    ...overrides,
  };
}

async function profile(uid: string) {
  return (await db.doc(`users/${uid}`).get()).data();
}

describe('syncSubscription', () => {
  it('grava a assinatura e passa o plano pago ao perfil, com a origem stripe', async () => {
    const uid = testUid();
    await seedProfile(uid);

    await expect(
      syncSubscription(db, { uid, snapshot: snapshot(uid), eventCreated: T0 }),
    ).resolves.toBe('applied');

    expect(await profile(uid)).toMatchObject({ planId: 'plus', planSource: 'stripe' });
    const account = (await billingAccountRef(db, uid).get()).data();
    expect(account).toMatchObject({
      stripeCustomerId: 'cus_1',
      lastEventCreated: T0,
      planId: 'plus',
      reviewAt: null,
      stripe: { subscriptionId: 'sub_1', status: 'active', planId: 'plus', pastDueSinceMs: null },
    });
  });

  it('fora de ordem: evento mais antigo que o último aplicado é ignorado', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { planId: 'pro' }),
      eventCreated: T0 + 10,
    });

    await expect(
      syncSubscription(db, {
        uid,
        snapshot: snapshot(uid, { status: 'incomplete' }),
        eventCreated: T0,
      }),
    ).resolves.toBe('stale');

    expect(await profile(uid)).toMatchObject({ planId: 'pro' });
    expect((await billingAccountRef(db, uid).get()).get('lastEventCreated')).toBe(T0 + 10);
  });

  it('past_due guarda o início da falha, mantém o plano na carência e o ativo limpa', async () => {
    const uid = testUid();
    await seedProfile(uid);
    const pastDue = snapshot(uid, { status: 'past_due' });

    await syncSubscription(db, { uid, snapshot: pastDue, eventCreated: T0 });
    await syncSubscription(db, { uid, snapshot: pastDue, eventCreated: T0 + 3600 });

    const account = (await billingAccountRef(db, uid).get()).data();
    expect(account?.['stripe']).toMatchObject({ pastDueSinceMs: T0 * 1000 });
    expect(account?.['reviewAt']).toEqual(Timestamp.fromMillis(T0 * 1000 + GRACE_PERIOD_MS));
    expect(await profile(uid)).toMatchObject({ planId: 'plus' });

    await syncSubscription(db, { uid, snapshot: snapshot(uid), eventCreated: T0 + 7200 });
    expect((await billingAccountRef(db, uid).get()).get('stripe.pastDueSinceMs')).toBeNull();
  });

  it('assinatura antiga encerrada não derruba a nova assinatura em vigor', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { subscriptionId: 'sub_2' }),
      eventCreated: T0,
    });

    await expect(
      syncSubscription(db, {
        uid,
        snapshot: snapshot(uid, { subscriptionId: 'sub_1', status: 'canceled' }),
        eventCreated: T0 + 5,
      }),
    ).resolves.toBe('superseded');
    expect(await profile(uid)).toMatchObject({ planId: 'plus' });
  });

  it('a renovação com o plano agendado aplica a troca e limpa o agendamento', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, { uid, snapshot: snapshot(uid), eventCreated: T0 });
    await billingAccountRef(db, uid).update({
      scheduledChange: { planId: 'pro', interval: 'year' },
    });

    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { planId: 'pro', interval: 'month' }),
      eventCreated: T0 + 1,
    });
    expect((await billingAccountRef(db, uid).get()).get('scheduledChange')).toEqual({
      planId: 'pro',
      interval: 'year',
    });

    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { planId: 'pro', interval: 'year' }),
      eventCreated: T0 + 2,
    });
    expect((await billingAccountRef(db, uid).get()).get('scheduledChange')).toBeNull();
    expect(await profile(uid)).toMatchObject({ planId: 'pro' });
  });

  it('sem perfil, não cria users/{uid}', async () => {
    const uid = testUid();
    await syncSubscription(db, { uid, snapshot: snapshot(uid), eventCreated: T0 });
    expect((await db.doc(`users/${uid}`).get()).exists).toBe(false);
    expect((await billingAccountRef(db, uid).get()).get('planId')).toBe('plus');
  });
});

describe('reviewAccount: revisão sob demanda da conta (#111)', () => {
  it('rebaixa para o Free quem passou da carência e deixa quem ainda está nela', async () => {
    const late = testUid();
    const inGrace = testUid();
    await seedProfile(late);
    await seedProfile(inGrace);
    const failedAt = T0;
    await syncSubscription(db, {
      uid: late,
      snapshot: snapshot(late, { subscriptionId: `sub_${late}`, status: 'past_due' }),
      eventCreated: failedAt,
    });
    await syncSubscription(db, {
      uid: inGrace,
      snapshot: snapshot(inGrace, { subscriptionId: `sub_${inGrace}`, status: 'past_due' }),
      eventCreated: failedAt + 3 * 86_400,
    });
    const gateway = fakeGateway();
    const at = new Date(failedAt * 1000 + GRACE_PERIOD_MS);

    await reviewAccount({ db, gateway }, late, at);
    await reviewAccount({ db, gateway }, inGrace, at);

    expect(await profile(late)).toMatchObject({ planId: 'free', planSource: 'free' });
    expect((await billingAccountRef(db, late).get()).get('reviewAt')).toBeNull();
    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', `sub_${late}`]);
    expect(await profile(inGrace)).toMatchObject({ planId: 'plus' });
    expect(gateway.calls).not.toContainEqual(['cancelSubscriptionNow', `sub_${inGrace}`]);
  });

  it('conta sem revisão vencida não chama a Stripe nem grava nada', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { subscriptionId: `sub_${uid}`, status: 'past_due' }),
      eventCreated: T0,
    });
    const before = (await billingAccountRef(db, uid).get()).get('updatedAt') as unknown;
    const gateway = fakeGateway();

    await reviewAccount({ db, gateway }, uid, new Date(T0 * 1000 + DAY));
    await reviewAccount({ db, gateway }, testUid(), new Date(T0 * 1000 + DAY));

    expect(gateway.calls).toEqual([]);
    expect((await billingAccountRef(db, uid).get()).get('updatedAt')).toEqual(before);
  });

  it('falha da Stripe no fim da carência rebaixa mesmo assim e tenta cancelar de novo na próxima requisição', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { subscriptionId: `sub_${uid}`, status: 'past_due' }),
      eventCreated: T0,
    });
    const at = new Date(T0 * 1000 + GRACE_PERIOD_MS);
    const failing = fakeGateway();
    failing.cancelSubscriptionNow = () => Promise.reject(new Error('stripe fora'));

    await reviewAccount({ db, gateway: failing }, uid, at);

    expect(await profile(uid)).toMatchObject({ planId: 'free', planSource: 'free' });
    expect((await billingAccountRef(db, uid).get()).get('stripe.status')).toBe('past_due');
    expect(error).toHaveBeenCalledWith(
      'billing.review_failed',
      expect.objectContaining({ uid, errorName: 'Error' }),
    );
    expect(JSON.stringify(error.mock.calls)).not.toContain('stripe fora');

    const gateway = fakeGateway();
    await reviewAccount({ db, gateway }, uid, new Date(at.getTime() + DAY));
    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', `sub_${uid}`]);
    expect((await billingAccountRef(db, uid).get()).get('stripe.status')).toBe('canceled');
    error.mockRestore();
  });

  it('o fim do período cancelado rebaixa sem chamar a Stripe', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { subscriptionId: `sub_${uid}`, cancelAtPeriodEnd: true }),
      eventCreated: T0,
    });
    const gateway = fakeGateway();

    await reviewAccount({ db, gateway }, uid, new Date(T0 * 1000 + 30 * DAY));

    expect(await profile(uid)).toMatchObject({ planId: 'free' });
    expect(gateway.calls).not.toContainEqual(['cancelSubscriptionNow', `sub_${uid}`]);
  });

  it('o fim da concessão manual rebaixa para o Free', async () => {
    const uid = testUid();
    await seedProfile(uid);
    const endsAtMs = T0 * 1000 + DAY;
    await updateAccount(db, uid, new Date(T0 * 1000), (account) => ({
      ...account,
      manualGrant: {
        planId: 'pro',
        endsAtMs,
        grantedBy: 'staff',
        reason: 'teste',
        grantedAtMs: T0 * 1000,
      },
    }));
    expect(await profile(uid)).toMatchObject({ planId: 'pro', planSource: 'manual' });

    await reviewAccount({ db, gateway: fakeGateway() }, uid, new Date(endsAtMs));

    expect(await profile(uid)).toMatchObject({ planId: 'free', planSource: 'free' });
    expect((await billingAccountRef(db, uid).get()).get('reviewAt')).toBeNull();
  });
});

describe('fim da carência com concessão manual e estado local (#10)', () => {
  it('com concessão manual vigente, a revisão vence no fim da carência e cancela a assinatura', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { subscriptionId: `sub_${uid}`, status: 'past_due' }),
      eventCreated: T0,
    });
    await updateAccount(db, uid, new Date(T0 * 1000), (account) => ({
      ...account,
      manualGrant: {
        planId: 'pro',
        endsAtMs: null,
        grantedBy: 'staff',
        reason: 'teste',
        grantedAtMs: T0 * 1000,
      },
    }));
    const graceEnd = T0 * 1000 + GRACE_PERIOD_MS;
    expect((await billingAccountRef(db, uid).get()).get('reviewAt')).toEqual(
      Timestamp.fromMillis(graceEnd),
    );

    const gateway = fakeGateway();
    await reviewAccount({ db, gateway }, uid, new Date(graceEnd));

    expect(gateway.calls).toContainEqual(['cancelSubscriptionNow', `sub_${uid}`]);
    expect(await profile(uid)).toMatchObject({ planId: 'pro', planSource: 'manual' });
  });

  it('depois de cancelar pelo fim da carência, a conta mostra a assinatura cancelada', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { subscriptionId: `sub_${uid}`, status: 'past_due' }),
      eventCreated: T0,
    });
    await updateAccount(db, uid, new Date(T0 * 1000), (account) => ({
      ...account,
      scheduledChange: { planId: 'pro', interval: 'month' },
    }));

    await reviewAccount({ db, gateway: fakeGateway() }, uid, new Date(T0 * 1000 + GRACE_PERIOD_MS));

    const account = (await billingAccountRef(db, uid).get()).data();
    expect(account).toMatchObject({
      stripe: { status: 'canceled', cancelAtPeriodEnd: false },
      scheduledChange: null,
      reviewAt: null,
    });
  });
});

describe('syncSubscription usa o relógio atual (#10)', () => {
  it('retry atrasado depois do fim da concessão manual não devolve o plano concedido', async () => {
    const uid = testUid();
    await seedProfile(uid);
    const grantEnd = T0 * 1000 + DAY;
    await updateAccount(db, uid, new Date(T0 * 1000), (account) => ({
      ...account,
      manualGrant: {
        planId: 'pro',
        endsAtMs: grantEnd,
        grantedBy: 'staff',
        reason: 'teste',
        grantedAtMs: T0 * 1000,
      },
    }));

    // Evento criado durante a concessão, entregue dois dias depois.
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { subscriptionId: `sub_${uid}`, status: 'canceled' }),
      eventCreated: T0 + 3600,
      now: new Date(grantEnd + DAY),
    });

    expect(await profile(uid)).toMatchObject({ planId: 'free', planSource: 'free' });
  });
});

describe('syncSubscription não regride o ciclo de vida da mesma assinatura (#10)', () => {
  it.each([
    ['no mesmo segundo', 0],
    ['com created maior', 5],
  ])('cancelada não volta a ativa por evento atrasado %s', async (_label, delta) => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, { uid, snapshot: snapshot(uid), eventCreated: T0 - 10 });
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { status: 'canceled' }),
      eventCreated: T0,
    });

    await expect(
      syncSubscription(db, { uid, snapshot: snapshot(uid), eventCreated: T0 + delta }),
    ).resolves.toBe('stale');

    expect(await profile(uid)).not.toMatchObject({ planId: 'plus' });
    const account = (await billingAccountRef(db, uid).get()).data();
    expect(account).toMatchObject({ stripe: { subscriptionId: 'sub_1', status: 'canceled' } });
  });

  it('incomplete_expired também é terminal para a mesma assinatura', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { status: 'incomplete_expired' }),
      eventCreated: T0,
    });

    await expect(
      syncSubscription(db, { uid, snapshot: snapshot(uid), eventCreated: T0 }),
    ).resolves.toBe('stale');

    const account = (await billingAccountRef(db, uid).get()).data();
    expect(account).toMatchObject({ stripe: { status: 'incomplete_expired' } });
  });

  it.each([
    ['no mesmo segundo', 0],
    ['com created maior', 5],
  ])('ativa não volta a incomplete %s', async (_label, delta) => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, { uid, snapshot: snapshot(uid), eventCreated: T0 });

    await expect(
      syncSubscription(db, {
        uid,
        snapshot: snapshot(uid, { status: 'incomplete' }),
        eventCreated: T0 + delta,
      }),
    ).resolves.toBe('stale');

    expect(await profile(uid)).toMatchObject({ planId: 'plus', planSource: 'stripe' });
    const account = (await billingAccountRef(db, uid).get()).data();
    expect(account).toMatchObject({ stripe: { status: 'active' } });
  });

  it('incomplete segue para active e depois para past_due normalmente', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { status: 'incomplete' }),
      eventCreated: T0,
    });
    await expect(
      syncSubscription(db, { uid, snapshot: snapshot(uid), eventCreated: T0 }),
    ).resolves.toBe('applied');
    await expect(
      syncSubscription(db, {
        uid,
        snapshot: snapshot(uid, { status: 'past_due' }),
        eventCreated: T0 + 1,
      }),
    ).resolves.toBe('applied');

    const account = (await billingAccountRef(db, uid).get()).data();
    expect(account).toMatchObject({ stripe: { status: 'past_due' } });
  });

  it('assinatura nova (outro id) depois de uma cancelada é aplicada, mesmo no mesmo segundo', async () => {
    const uid = testUid();
    await seedProfile(uid);
    await syncSubscription(db, {
      uid,
      snapshot: snapshot(uid, { status: 'canceled' }),
      eventCreated: T0,
    });

    await expect(
      syncSubscription(db, {
        uid,
        snapshot: snapshot(uid, { subscriptionId: 'sub_2', planId: 'pro' }),
        eventCreated: T0,
      }),
    ).resolves.toBe('applied');

    expect(await profile(uid)).toMatchObject({ planId: 'pro', planSource: 'stripe' });
    const account = (await billingAccountRef(db, uid).get()).data();
    expect(account).toMatchObject({ stripe: { subscriptionId: 'sub_2', status: 'active' } });
  });
});

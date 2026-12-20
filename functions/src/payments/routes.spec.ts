import express from 'express';
import request from 'supertest';
import { billingStatusSchema } from '@ai-chat/shared';
import { errorHandler } from '../errors';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { seedConversionRate, testDb, testUid } from '../testing/firestore';
import { TEST_PRICES, fakeGateway, seedPaidPlans, seedProfile } from '../testing/stripe';
import { billingAccountRef, reviewAccount, syncSubscription } from './accounts';
import type { SubscriptionSnapshot } from './stripe-mapper';
import { billingRoutes } from './routes';

const db = testDb();
const NOW = new Date('2027-01-10T12:00:00Z');
const DAY = 86_400_000;
const BASE = 'https://javi-chat.web.app';
const REQUEST_ID = '3f1c8d2e-4b5a-4c6d-8e7f-9a0b1c2d3e4f';

beforeEach(async () => {
  await seedConversionRate(db, 'rate-brl-40', 1000, { pointsPerBrl: 40 });
  await seedPaidPlans(db);
  await db.doc('plans/free').set({
    maxTokens: 1024,
    contextTokens: 4000,
    allowanceNanoUsd: 1,
    models: { gpt: 'm-gpt' },
  });
});

function setup(enabled = true) {
  const gateway = fakeGateway();
  const app = express();
  app.use(express.json());
  app.use(
    billingRoutes({
      db,
      verifyIdToken: fakeVerifyIdToken,
      now: () => NOW,
      gateway,
      billingEnabled: () => enabled,
      appBaseUrl: BASE,
      reviewAccount: (uid) => reviewAccount({ db, gateway }, uid, NOW),
    }),
  );
  app.use(errorHandler);
  return { app, gateway };
}

function auth(uid: string) {
  return `Bearer ${fakeIdToken({ uid })}`;
}

async function subscribe(uid: string, overrides: Partial<SubscriptionSnapshot> = {}) {
  await syncSubscription(db, {
    uid,
    eventCreated: Math.floor(NOW.getTime() / 1000) - 60,
    snapshot: {
      uid,
      customerId: `cus_${uid}`,
      subscriptionId: `sub_${uid}`,
      status: 'active',
      planId: 'plus',
      interval: 'month',
      currentPeriodStartMs: NOW.getTime() - 5 * DAY,
      currentPeriodEndMs: NOW.getTime() + 25 * DAY,
      cancelAtPeriodEnd: false,
      ...overrides,
    },
  });
}

describe('GET /billing', () => {
  it('mostra os planos com os preços da #10, mesmo com a cobrança desligada', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const { app } = setup(false);

    const response = await request(app).get('/billing').set('Authorization', auth(uid));

    expect(response.status).toBe(200);
    expect(billingStatusSchema.parse(response.body)).toEqual({
      enabled: false,
      planId: 'free',
      planSource: 'free',
      plans: [
        {
          planId: 'plus',
          label: 'Plus',
          priceBrlCents: 3000,
          annualPriceBrlCents: 30_000,
          allowancePoints: 5000,
        },
        {
          planId: 'pro',
          label: 'Pro',
          priceBrlCents: 9000,
          annualPriceBrlCents: 90_000,
          allowancePoints: 16_000,
        },
      ],
      subscription: null,
    });
  });

  it('mostra a assinatura em carência com o fim do prazo', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await subscribe(uid, { status: 'past_due' });

    const response = await request(setup().app).get('/billing').set('Authorization', auth(uid));

    const failedAt = Math.floor(NOW.getTime() / 1000) - 60;
    expect(response.body).toMatchObject({
      planId: 'plus',
      planSource: 'stripe',
      subscription: {
        planId: 'plus',
        interval: 'month',
        status: 'past_due',
        cancelAtPeriodEnd: false,
        graceEndsAt: new Date(failedAt * 1000 + 7 * DAY).toISOString(),
        scheduledChange: null,
      },
    });
  });
});

describe('POST /billing/checkout', () => {
  it('com a cobrança desligada, recusa sem chamar a Stripe', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const { app, gateway } = setup(false);

    const response = await request(app)
      .post('/billing/checkout')
      .set('Authorization', auth(uid))
      .send({ kind: 'subscription', planId: 'plus', interval: 'month', requestId: REQUEST_ID });

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'BILLING_DISABLED' });
    expect(gateway.calls).toEqual([]);
  });

  it('assinatura: cria o cliente uma vez e abre o checkout só com cartão, idempotente pelo requestId', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const { app, gateway } = setup();
    const body = { kind: 'subscription', planId: 'pro', interval: 'year', requestId: REQUEST_ID };

    const first = await request(app)
      .post('/billing/checkout')
      .set('Authorization', auth(uid))
      .send(body);
    await request(app).post('/billing/checkout').set('Authorization', auth(uid)).send(body);

    expect(first.status).toBe(200);
    expect(first.body).toEqual({ url: 'https://checkout.test/cs_1' });
    const customers = gateway.calls.filter(([name]) => name === 'createCustomer');
    expect(customers).toEqual([['createCustomer', uid, `customer:${uid}`]]);
    expect((await db.doc(`stripeCustomers/cus_${uid}`).get()).get('uid')).toBe(uid);
    expect((await billingAccountRef(db, uid).get()).get('stripeCustomerId')).toBe(`cus_${uid}`);
    const sessions = gateway.calls.filter(([name]) => name === 'createCheckoutSession');
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toEqual([
      'createCheckoutSession',
      {
        mode: 'subscription',
        customer: `cus_${uid}`,
        client_reference_id: uid,
        line_items: [{ price: TEST_PRICES.pro.year, quantity: 1 }],
        allowed_payment_method_types: ['card'],
        subscription_data: { metadata: { uid } },
        metadata: { uid, kind: 'subscription' },
        success_url: `${BASE}/planos?checkout=sucesso`,
        cancel_url: `${BASE}/planos?checkout=cancelado`,
        locale: 'pt-BR',
      },
      `checkout:${uid}:${REQUEST_ID}`,
    ]);
    expect(sessions[1]?.[2]).toBe(`checkout:${uid}:${REQUEST_ID}`);
  });

  it('origem chat (#113): o retorno da Stripe leva de=chat, para o Voltar ir ao chat', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const { app, gateway } = setup();

    for (const body of [
      { kind: 'subscription', planId: 'plus', interval: 'month', origin: 'chat' },
      { kind: 'top_up', amountBrlCents: 2500, origin: 'chat' },
    ]) {
      const response = await request(app)
        .post('/billing/checkout')
        .set('Authorization', auth(uid))
        .send({ ...body, requestId: crypto.randomUUID() });
      expect(response.status).toBe(200);
    }

    const urls = gateway.calls
      .filter(([name]) => name === 'createCheckoutSession')
      .map(([, params]) => {
        const { success_url, cancel_url } = params as Record<string, string>;
        return [success_url, cancel_url];
      });
    expect(urls).toEqual([
      [`${BASE}/planos?checkout=sucesso&de=chat`, `${BASE}/planos?checkout=cancelado&de=chat`],
      [`${BASE}/planos?recarga=sucesso&de=chat`, `${BASE}/planos?recarga=cancelada&de=chat`],
    ]);
  });

  it('origem fora da lista (#113) é ignorada: sem de= e sem redirecionamento externo', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const { app, gateway } = setup();

    const response = await request(app)
      .post('/billing/checkout')
      .set('Authorization', auth(uid))
      .send({
        kind: 'subscription',
        planId: 'plus',
        interval: 'month',
        requestId: REQUEST_ID,
        origin: 'https://exemplo.com',
      });

    expect(response.status).toBe(200);
    const session = gateway.calls.find(([name]) => name === 'createCheckoutSession');
    expect(session?.[1]).toMatchObject({
      success_url: `${BASE}/planos?checkout=sucesso`,
      cancel_url: `${BASE}/planos?checkout=cancelado`,
    });
  });

  it('o Free sem telefone verificado pode assinar', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const response = await request(setup().app)
      .post('/billing/checkout')
      .set('Authorization', `Bearer ${fakeIdToken({ uid })}`)
      .send({ kind: 'subscription', planId: 'plus', interval: 'month', requestId: REQUEST_ID });
    expect(response.status).toBe(200);
  });

  it('quem já tem assinatura em vigor recebe 409 ALREADY_SUBSCRIBED', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await subscribe(uid);
    const response = await request(setup().app)
      .post('/billing/checkout')
      .set('Authorization', auth(uid))
      .send({ kind: 'subscription', planId: 'pro', interval: 'month', requestId: REQUEST_ID });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'ALREADY_SUBSCRIBED' });
  });

  it('plano sem preço da Stripe falha fechado com 503 PRICE_UNAVAILABLE', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await db.doc('plans/plus').update({ stripePriceIds: { month: 'price_plus_month' } });
    const response = await request(setup().app)
      .post('/billing/checkout')
      .set('Authorization', auth(uid))
      .send({ kind: 'subscription', planId: 'plus', interval: 'year', requestId: REQUEST_ID });
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'PRICE_UNAVAILABLE' });
  });

  it('corpo fora do contrato responde 400', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const response = await request(setup().app)
      .post('/billing/checkout')
      .set('Authorization', auth(uid))
      .send({ kind: 'subscription', planId: 'free', interval: 'month', requestId: REQUEST_ID });
    expect(response.status).toBe(400);
  });

  it('recarga: pagamento avulso com cartão e Pix no valor pedido', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const { app, gateway } = setup();

    const response = await request(app)
      .post('/billing/checkout')
      .set('Authorization', auth(uid))
      .send({ kind: 'top_up', amountBrlCents: 2500, requestId: REQUEST_ID });

    expect(response.status).toBe(200);
    const session = gateway.calls.find(([name]) => name === 'createCheckoutSession');
    expect(session).toEqual([
      'createCheckoutSession',
      {
        mode: 'payment',
        customer: `cus_${uid}`,
        client_reference_id: uid,
        line_items: [
          {
            quantity: 1,
            price_data: {
              currency: 'brl',
              unit_amount: 2500,
              product_data: { name: 'Recarga de pontos do javi-chat' },
            },
          },
        ],
        allowed_payment_method_types: ['card', 'pix'],
        payment_intent_data: {
          metadata: { uid, kind: 'top_up', conversionRateId: 'rate-brl-40' },
        },
        metadata: { uid, kind: 'top_up', conversionRateId: 'rate-brl-40' },
        success_url: `${BASE}/planos?recarga=sucesso`,
        cancel_url: `${BASE}/planos?recarga=cancelada`,
        locale: 'pt-BR',
      },
      `checkout:${uid}:${REQUEST_ID}`,
    ]);
  });
});

describe('fator da recarga (#10)', () => {
  it('sem pointsPerBrl na versão vigente, 503 TOP_UP_RATE_UNAVAILABLE sem abrir checkout', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await seedConversionRate(db, 'rate-sem-brl', 1000);
    const { app, gateway } = setup();

    const response = await request(app)
      .post('/billing/checkout')
      .set('Authorization', auth(uid))
      .send({ kind: 'top_up', amountBrlCents: 2500, requestId: REQUEST_ID });

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'TOP_UP_RATE_UNAVAILABLE' });
    expect(gateway.calls.filter(([name]) => name === 'createCheckoutSession')).toEqual([]);
  });
});

describe('faixa da recarga (R$ 10,00 a R$ 500,00)', () => {
  it.each([999, 50_001])(
    '%i centavos: 400 TOP_UP_AMOUNT_OUT_OF_RANGE sem abrir checkout',
    async (amount) => {
      const uid = testUid();
      await seedProfile(db, uid);
      const { app, gateway } = setup();

      const response = await request(app)
        .post('/billing/checkout')
        .set('Authorization', auth(uid))
        .send({ kind: 'top_up', amountBrlCents: amount, requestId: REQUEST_ID });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ code: 'TOP_UP_AMOUNT_OUT_OF_RANGE' });
      expect(gateway.calls.filter(([name]) => name === 'createCheckoutSession')).toEqual([]);
    },
  );

  it.each([1000, 50_000])('%i centavos (limite incluído) abre o checkout', async (amount) => {
    const uid = testUid();
    await seedProfile(db, uid);
    const { app } = setup();

    const response = await request(app)
      .post('/billing/checkout')
      .set('Authorization', auth(uid))
      .send({ kind: 'top_up', amountBrlCents: amount, requestId: REQUEST_ID });

    expect(response.status).toBe(200);
  });
});

describe('troca de plano e cancelamento (valem na renovação)', () => {
  it('sem assinatura, 409 NO_SUBSCRIPTION', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const app = setup().app;
    for (const path of ['/billing/subscription/change', '/billing/subscription/cancel']) {
      const response = await request(app)
        .post(path)
        .set('Authorization', auth(uid))
        .send({ planId: 'pro', interval: 'month' });
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ code: 'NO_SUBSCRIPTION' });
    }
  });

  it('agenda a troca para a renovação e mantém o plano atual até lá', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await subscribe(uid);
    const { app, gateway } = setup();

    const response = await request(app)
      .post('/billing/subscription/change')
      .set('Authorization', auth(uid))
      .send({ planId: 'pro', interval: 'year' });

    expect(response.status).toBe(200);
    expect(gateway.calls).toEqual([
      [
        'scheduleChangeAtRenewal',
        `sub_${uid}`,
        { priceId: TEST_PRICES.pro.year, interval: 'year' },
      ],
    ]);
    expect(response.body).toMatchObject({
      planId: 'plus',
      subscription: { planId: 'plus', scheduledChange: { planId: 'pro', interval: 'year' } },
    });
  });

  it('pedir o plano atual desfaz a troca agendada', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await subscribe(uid);
    const { app, gateway } = setup();
    await request(app)
      .post('/billing/subscription/change')
      .set('Authorization', auth(uid))
      .send({ planId: 'pro', interval: 'month' });

    const response = await request(app)
      .post('/billing/subscription/change')
      .set('Authorization', auth(uid))
      .send({ planId: 'plus', interval: 'month' });

    expect(gateway.calls.at(-1)).toEqual(['clearScheduledChange', `sub_${uid}`]);
    expect(response.body).toMatchObject({ subscription: { scheduledChange: null } });
  });

  it('cancela no fim do período: acesso até o vencimento, e retomar desfaz', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await subscribe(uid);
    const { app, gateway } = setup();

    const canceled = await request(app)
      .post('/billing/subscription/cancel')
      .set('Authorization', auth(uid));
    expect(canceled.status).toBe(200);
    expect(canceled.body).toMatchObject({
      planId: 'plus',
      subscription: { cancelAtPeriodEnd: true, scheduledChange: null },
    });

    const change = await request(app)
      .post('/billing/subscription/change')
      .set('Authorization', auth(uid))
      .send({ planId: 'pro', interval: 'month' });
    expect(change.status).toBe(409);
    expect(change.body).toMatchObject({ code: 'SUBSCRIPTION_CANCELING' });

    const resumed = await request(app)
      .post('/billing/subscription/resume')
      .set('Authorization', auth(uid));
    expect(resumed.body).toMatchObject({ subscription: { cancelAtPeriodEnd: false } });
    expect(gateway.calls).toEqual([
      ['setCancelAtPeriodEnd', `sub_${uid}`, true],
      ['setCancelAtPeriodEnd', `sub_${uid}`, false],
    ]);
  });
});

describe('POST /billing/portal', () => {
  it('abre o portal da Stripe do cliente com retorno para /planos', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await subscribe(uid);
    const { app, gateway } = setup();

    const response = await request(app).post('/billing/portal').set('Authorization', auth(uid));

    expect(response.body).toEqual({ url: 'https://portal.test' });
    expect(gateway.calls).toEqual([['createPortalSession', `cus_${uid}`, `${BASE}/planos`]]);
  });

  it('origem chat (#113): o retorno do portal leva de=chat; outra origem é ignorada', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    await subscribe(uid);
    const { app, gateway } = setup();

    for (const origin of ['chat', 'https://exemplo.com']) {
      const response = await request(app)
        .post('/billing/portal')
        .set('Authorization', auth(uid))
        .send({ origin });
      expect(response.status).toBe(200);
    }

    expect(gateway.calls).toEqual([
      ['createPortalSession', `cus_${uid}`, `${BASE}/planos?de=chat`],
      ['createPortalSession', `cus_${uid}`, `${BASE}/planos`],
    ]);
  });

  it('sem cliente na Stripe, 409 NO_SUBSCRIPTION', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const response = await request(setup().app)
      .post('/billing/portal')
      .set('Authorization', auth(uid));
    expect(response.status).toBe(409);
  });
});

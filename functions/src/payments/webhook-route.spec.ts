import Stripe from 'stripe';
import request from 'supertest';
import { logger } from 'firebase-functions';
import { seedConversionRate, testDb, testUid } from '../testing/firestore';
import { fakeGateway, fakeSubscription, seedPaidPlans, seedProfile } from '../testing/stripe';
import { createApp } from '../app';
import { fakeVerifyIdToken } from '../testing/auth';
import { stripeEventVerifier } from './webhook-app';

const db = testDb();
const SECRET = 'whsec_test_placeholder';
const T0 = 1_798_000_000;

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
  await seedPaidPlans(db);
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** Webhook servido pela função `api` (#111), na rota `POST /webhooks/stripe`. */
function app(enabled = true) {
  return createApp({
    db,
    verifyIdToken: fakeVerifyIdToken,
    ipHashSecret: () => 'segredo-de-teste',
    sendOobEmail: () => Promise.resolve(),
    openrouterApiKey: () => 'sk-test',
    safetyApiKey: () => 'sk-safety-test',
    now: () => new Date(T0 * 1000),
    allowedOrigins: ['https://javi-chat.web.app'],
    billing: {
      gateway: fakeGateway(),
      enabled: () => enabled,
      appBaseUrl: 'https://javi-chat.web.app',
      verifyEvent: stripeEventVerifier(() => SECRET),
    },
  });
}

function signed(payload: string, secret = SECRET) {
  return Stripe.webhooks.generateTestHeaderString({ payload, secret });
}

describe('webhook da Stripe na API (POST /webhooks/stripe, #111)', () => {
  it('aceita evento assinado e aplica a assinatura', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const payload = JSON.stringify({
      id: `evt_${uid}`,
      object: 'event',
      type: 'customer.subscription.updated',
      created: T0,
      data: { object: fakeSubscription({ uid, start: T0 }) },
    });

    const response = await request(app())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signed(payload))
      .send(payload);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ received: true, outcome: 'processed' });
    expect((await db.doc(`users/${uid}`).get()).get('planId')).toBe('plus');
  });

  it('replay pelo HTTP responde 200 como duplicado', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const payload = JSON.stringify({
      id: `evt_${uid}`,
      object: 'event',
      type: 'customer.subscription.updated',
      created: T0,
      data: { object: fakeSubscription({ uid, start: T0 }) },
    });
    const send = () =>
      request(app())
        .post('/webhooks/stripe')
        .set('Content-Type', 'application/json')
        .set('Stripe-Signature', signed(payload))
        .send(payload);

    await send();
    const again = await send();
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ received: true, outcome: 'duplicate' });
  });

  it('recusa assinatura inválida ou ausente com 400, sem processar nem logar o corpo', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const payload = JSON.stringify({ id: 'evt_forged', object: 'event', type: 'x', created: T0 });

    const forged = await request(app())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signed(payload, 'whsec_outra'))
      .send(payload);
    const missing = await request(app())
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .send(payload);

    expect(forged.status).toBe(400);
    expect(forged.body).toMatchObject({ code: 'INVALID_SIGNATURE' });
    expect(missing.status).toBe(400);
    expect((await db.doc('stripeEvents/evt_forged').get()).exists).toBe(false);
    expect(warn).toHaveBeenCalledWith('billing.webhook_invalid_signature');
  });

  it('com BILLING_ENABLED desligada, responde 503 sem processar', async () => {
    const payload = JSON.stringify({ id: 'evt_off', object: 'event', type: 'x', created: T0 });
    const response = await request(app(false))
      .post('/webhooks/stripe')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signed(payload))
      .send(payload);
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'BILLING_DISABLED' });
    expect((await db.doc('stripeEvents/evt_off').get()).exists).toBe(false);
  });

  it('não depende do CORS do site: a Stripe chama sem origem liberada', async () => {
    const uid = testUid();
    await seedProfile(db, uid);
    const payload = JSON.stringify({
      id: `evt_${uid}`,
      object: 'event',
      type: 'customer.subscription.updated',
      created: T0,
      data: { object: fakeSubscription({ uid, start: T0 }) },
    });

    const response = await request(app())
      .post('/webhooks/stripe')
      .set('Origin', 'https://stripe.com')
      .set('Content-Type', 'application/json')
      .set('Stripe-Signature', signed(payload))
      .send(payload);

    expect(response.status).toBe(200);
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect((await db.doc(`stripeEvents/evt_${uid}`).get()).exists).toBe(true);
  });
});

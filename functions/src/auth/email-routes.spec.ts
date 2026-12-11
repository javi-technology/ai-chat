import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { apiErrorSchema } from '@ai-chat/shared';
import { createApp, type AppDeps } from '../app';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { testDb, testUid } from '../testing/firestore';

const db = testDb();
const NOW = new Date('2026-12-03T12:00:00.000Z');

function deps(overrides: Partial<AppDeps> = {}): AppDeps {
  const secret = randomUUID();
  return {
    db,
    verifyIdToken: fakeVerifyIdToken,
    ipHashSecret: () => secret,
    now: () => NOW,
    sendOobEmail: vi.fn(() => Promise.resolve()),
    openrouterApiKey: () => 'sk-test',
    safetyApiKey: () => 'sk-safety-test',
    ...overrides,
  };
}

function randomEmail(): string {
  return `pessoa-${randomUUID()}@example.com`;
}

beforeEach(async () => {
  await db.doc('config/rateLimits').delete();
});

describe('POST /auth/password-reset', () => {
  it('pede o e-mail de nova senha com o e-mail normalizado e responde 204', async () => {
    const appDeps = deps();
    const email = randomEmail();

    const response = await request(createApp(appDeps))
      .post('/auth/password-reset')
      .send({ email: ` ${email.toUpperCase()} ` });

    expect(response.status).toBe(204);
    expect(appDeps.sendOobEmail).toHaveBeenCalledWith({ requestType: 'PASSWORD_RESET', email });
  });

  it('responde 400 INVALID_EMAIL sem chamar o Firebase para e-mail inválido', async () => {
    const appDeps = deps();

    const response = await request(createApp(appDeps))
      .post('/auth/password-reset')
      .send({ email: 'ana' });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ code: 'INVALID_EMAIL', message: 'Informe um e-mail válido.' });
    expect(appDeps.sendOobEmail).not.toHaveBeenCalled();
  });

  it('recusa com 429 RATE_LIMITED o 4º pedido na hora para o mesmo e-mail', async () => {
    const appDeps = deps();
    const app = createApp(appDeps);
    const email = randomEmail();
    const reset = (ip: string) =>
      request(app).post('/auth/password-reset').set('X-Forwarded-For', ip).send({ email });
    for (const ip of ['198.51.100.1', '198.51.100.2', '198.51.100.3']) {
      expect((await reset(ip)).status).toBe(204);
    }

    const response = await reset('198.51.100.4');

    expect(response.status).toBe(429);
    expect(apiErrorSchema.parse(response.body).code).toBe('RATE_LIMITED');
    expect(response.headers['retry-after']).toBeDefined();
    expect(appDeps.sendOobEmail).toHaveBeenCalledTimes(3);
  });

  it('conta e-mail e IP separados: o 4º pedido do mesmo e-mail cai antes do limite do IP', async () => {
    const appDeps = deps();
    const app = createApp(appDeps);
    const email = randomEmail();
    const reset = (to: string) =>
      request(app)
        .post('/auth/password-reset')
        .set('X-Forwarded-For', '203.0.113.20')
        .send({ email: to });
    for (let i = 0; i < 3; i++) expect((await reset(email)).status).toBe(204);

    expect((await reset(email)).status).toBe(429);
    // O IP ainda tem folga (4 de 10): outro e-mail do mesmo IP passa.
    expect((await reset(randomEmail())).status).toBe(204);
    expect(appDeps.sendOobEmail).toHaveBeenCalledTimes(4);
  });

  it('recusa com 429 o 11º pedido na hora vindo do mesmo IP', async () => {
    const app = createApp(deps());
    const reset = () =>
      request(app)
        .post('/auth/password-reset')
        .set('X-Forwarded-For', '203.0.113.9')
        .send({ email: randomEmail() });
    for (let i = 0; i < 10; i++) expect((await reset()).status).toBe(204);

    expect((await reset()).status).toBe(429);
  });

  it('guarda o e-mail só como HMAC no contador', async () => {
    const email = randomEmail();
    await request(createApp(deps())).post('/auth/password-reset').send({ email });

    const counters = await db.collection('rateLimits').get();
    const stored = JSON.stringify(counters.docs.map((d) => [d.id, d.data()]));
    expect(stored).not.toContain(email);
    expect(stored).not.toContain(email.split('@')[0]);
  });
});

describe('POST /auth/verification-email', () => {
  it('responde 401 sem autenticação', async () => {
    const response = await request(createApp(deps())).post('/auth/verification-email');

    expect(response.status).toBe(401);
  });

  it('reenvia com o próprio ID token verificado, nunca com e-mail do corpo', async () => {
    const appDeps = deps();
    const email = randomEmail();
    const token = fakeIdToken({ uid: testUid(), emailVerified: false, email });

    const response = await request(createApp(appDeps))
      .post('/auth/verification-email')
      .set('Authorization', `Bearer ${token}`)
      .send({ email: 'outra@example.com' });

    expect(response.status).toBe(204);
    expect(appDeps.sendOobEmail).toHaveBeenCalledWith({
      requestType: 'VERIFY_EMAIL',
      idToken: token,
    });
  });

  it('não reenvia para quem já confirmou o e-mail', async () => {
    const appDeps = deps();
    const token = fakeIdToken({ uid: testUid(), email: randomEmail() });

    const response = await request(createApp(appDeps))
      .post('/auth/verification-email')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(204);
    expect(appDeps.sendOobEmail).not.toHaveBeenCalled();
  });

  it('recusa com 429 RATE_LIMITED o 4º reenvio na hora', async () => {
    const appDeps = deps();
    const app = createApp(appDeps);
    const token = fakeIdToken({ uid: testUid(), emailVerified: false, email: randomEmail() });
    const resend = () =>
      request(app).post('/auth/verification-email').set('Authorization', `Bearer ${token}`);
    for (let i = 0; i < 3; i++) expect((await resend()).status).toBe(204);

    const response = await resend();

    expect(response.status).toBe(429);
    expect(apiErrorSchema.parse(response.body).code).toBe('RATE_LIMITED');
    expect(appDeps.sendOobEmail).toHaveBeenCalledTimes(3);
  });

  it('responde 503 quando o Firebase não aceita o envio', async () => {
    const { HttpError } = await import('../errors');
    const appDeps = deps({
      sendOobEmail: () =>
        Promise.reject(new HttpError(503, 'EMAIL_SERVICE_UNAVAILABLE', 'indisponível')),
    });
    const token = fakeIdToken({ uid: testUid(), emailVerified: false, email: randomEmail() });

    const response = await request(createApp(appDeps))
      .post('/auth/verification-email')
      .set('Authorization', `Bearer ${token}`);

    expect(response.status).toBe(503);
    expect(apiErrorSchema.parse(response.body).code).toBe('EMAIL_SERVICE_UNAVAILABLE');
  });
});

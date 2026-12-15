import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { Timestamp } from 'firebase-admin/firestore';
import { apiErrorSchema, userProfileSchema } from '@ai-chat/shared';
import { createApp, type AppDeps } from '../app';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { testDb, testUid } from '../testing/firestore';

const db = testDb();
const NOW = new Date('2026-12-03T12:00:00.000Z');

function deps(overrides: Partial<AppDeps> = {}): AppDeps {
  // Segredo novo por app: cada teste tem a própria chave de IP no rate limit.
  const secret = randomUUID();
  return {
    db,
    verifyIdToken: fakeVerifyIdToken,
    ipHashSecret: () => secret,
    sendOobEmail: () => Promise.resolve(),
    openrouterApiKey: () => 'sk-test',
    safetyApiKey: () => 'sk-safety-test',
    now: () => NOW,
    ...overrides,
  };
}

function bearer(uid: string, emailVerified = true): string {
  return `Bearer ${fakeIdToken({ uid, emailVerified })}`;
}

beforeEach(async () => {
  await db.doc('config/legal').set({ termsVersion: 'termos-v1', privacyVersion: 'privacidade-v1' });
});

describe('POST /me', () => {
  it('responde 401 sem autenticação', async () => {
    const response = await request(createApp(deps())).post('/me').send({ termsAccepted: true });

    expect(response.status).toBe(401);
  });

  it('responde 403 EMAIL_NOT_VERIFIED e não cria perfil com e-mail não verificado', async () => {
    const uid = testUid();
    const response = await request(createApp(deps()))
      .post('/me')
      .set('Authorization', bearer(uid, false))
      .send({ termsAccepted: true });

    expect(response.status).toBe(403);
    expect(apiErrorSchema.parse(response.body).code).toBe('EMAIL_NOT_VERIFIED');
    expect((await db.doc(`users/${uid}`).get()).exists).toBe(false);
  });

  it('responde 400 TERMS_NOT_ACCEPTED sem o aceite dos termos', async () => {
    const uid = testUid();
    const response = await request(createApp(deps()))
      .post('/me')
      .set('Authorization', bearer(uid))
      .send({ termsAccepted: false });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      code: 'TERMS_NOT_ACCEPTED',
      message: 'Aceite os termos de uso e a política de privacidade para continuar.',
    });
    expect((await db.doc(`users/${uid}`).get()).exists).toBe(false);
  });

  it('falha fechado com 503 TERMS_VERSION_UNAVAILABLE sem versão configurada', async () => {
    await db.doc('config/legal').delete();
    const uid = testUid();

    const response = await request(createApp(deps()))
      .post('/me')
      .set('Authorization', bearer(uid))
      .send({ termsAccepted: true });

    expect(response.status).toBe(503);
    expect(apiErrorSchema.parse(response.body).code).toBe('TERMS_VERSION_UNAVAILABLE');
    expect((await db.doc(`users/${uid}`).get()).exists).toBe(false);
  });

  it('falha fechado quando a configuração tem formato inesperado', async () => {
    await db.doc('config/legal').set({ termsVersion: 1 });

    const response = await request(createApp(deps()))
      .post('/me')
      .set('Authorization', bearer(testUid()))
      .send({ termsAccepted: true });

    expect(response.status).toBe(503);
    expect(apiErrorSchema.parse(response.body).code).toBe('TERMS_VERSION_UNAVAILABLE');
  });

  it('cria users/{uid} com as versões da configuração e a data do aceite', async () => {
    const uid = testUid();

    const response = await request(createApp(deps()))
      .post('/me')
      .set('Authorization', bearer(uid))
      .send({ termsAccepted: true });

    expect(response.status).toBe(201);
    expect(userProfileSchema.parse(response.body)).toEqual({
      termsVersion: 'termos-v1',
      privacyVersion: 'privacidade-v1',
      termsAcceptedAt: NOW.toISOString(),
      planId: 'free',
    });
    const stored = await db.doc(`users/${uid}`).get();
    expect(stored.get('termsVersion')).toBe('termos-v1');
    expect(stored.get('privacyVersion')).toBe('privacidade-v1');
    expect((stored.get('termsAcceptedAt') as Timestamp).toDate()).toEqual(NOW);
    // Início desta conta: o ledger de uma conta excluída antes fica oculto.
    expect((stored.get('accountEpoch') as Timestamp).toDate()).toEqual(NOW);
  });

  it('não duplica nem regrava o aceite quando o perfil já existe', async () => {
    const uid = testUid();
    const app = createApp(deps());
    await request(app).post('/me').set('Authorization', bearer(uid)).send({ termsAccepted: true });
    await db
      .doc('config/legal')
      .set({ termsVersion: 'termos-v2', privacyVersion: 'privacidade-v2' });

    const later = createApp(deps({ now: () => new Date('2026-12-04T00:00:00.000Z') }));
    const response = await request(later)
      .post('/me')
      .set('Authorization', bearer(uid))
      .send({ termsAccepted: true });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      termsVersion: 'termos-v1',
      privacyVersion: 'privacidade-v1',
      termsAcceptedAt: NOW.toISOString(),
      planId: 'free',
    });
  });
});

describe('POST /me com rate limit por IP', () => {
  it('recusa com 429 RATE_LIMITED o 6º cadastro na hora vindo do mesmo IP', async () => {
    const app = createApp(deps());
    const create = () =>
      request(app)
        .post('/me')
        .set('X-Forwarded-For', '198.51.100.10')
        .set('Authorization', bearer(testUid()))
        .send({ termsAccepted: true });
    for (let i = 0; i < 5; i++) expect((await create()).status).toBe(201);

    const response = await create();

    expect(response.status).toBe(429);
    expect(apiErrorSchema.parse(response.body).code).toBe('RATE_LIMITED');
  });
});

describe('GET /me', () => {
  it('responde 404 PROFILE_NOT_FOUND para quem ainda não é usuário do ai-chat', async () => {
    const response = await request(createApp(deps()))
      .get('/me')
      .set('Authorization', bearer(testUid()));

    expect(response.status).toBe(404);
    expect(response.body).toEqual({
      code: 'PROFILE_NOT_FOUND',
      message: 'Conta ainda não cadastrada no javi-chat.',
    });
  });

  it('devolve o perfil do usuário', async () => {
    const uid = testUid();
    const app = createApp(deps());
    await request(app).post('/me').set('Authorization', bearer(uid)).send({ termsAccepted: true });

    const response = await request(app).get('/me').set('Authorization', bearer(uid));

    expect(response.status).toBe(200);
    expect(userProfileSchema.parse(response.body).termsVersion).toBe('termos-v1');
  });

  it('informa o plano gravado no perfil', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({
      termsVersion: 'v1',
      privacyVersion: 'v1',
      termsAcceptedAt: Timestamp.fromDate(NOW),
      planId: 'pro',
    });

    const response = await request(createApp(deps())).get('/me').set('Authorization', bearer(uid));

    expect(userProfileSchema.parse(response.body).planId).toBe('pro');
  });

  it('responde 403 EMAIL_NOT_VERIFIED com e-mail não verificado', async () => {
    const response = await request(createApp(deps()))
      .get('/me')
      .set('Authorization', bearer(testUid(), false));

    expect(response.status).toBe(403);
  });
});

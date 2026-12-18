import express from 'express';
import request from 'supertest';
import { apiErrorSchema } from '@ai-chat/shared';
import { currentUser } from '../auth/authenticate';
import { errorHandler } from '../errors';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { testDb, testUid } from '../testing/firestore';
import { requireAiChatUser } from './require-user';

const db = testDb();

function chatLikeApp() {
  const app = express();
  app.post('/chat', ...requireAiChatUser({ db, verifyIdToken: fakeVerifyIdToken }), (_req, res) => {
    res.json({ uid: currentUser(res).uid });
  });
  app.use(errorHandler);
  return app;
}

describe('requireAiChatUser', () => {
  it('nega acesso sem verificação de e-mail mesmo com perfil', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ termsVersion: 'v1' });

    const response = await request(chatLikeApp())
      .post('/chat')
      .set('Authorization', `Bearer ${fakeIdToken({ uid, emailVerified: false })}`);

    expect(response.status).toBe(403);
    expect(apiErrorSchema.parse(response.body).code).toBe('EMAIL_NOT_VERIFIED');
  });

  it('nega acesso com 403 PROFILE_REQUIRED a quem não tem users/{uid}', async () => {
    const response = await request(chatLikeApp())
      .post('/chat')
      .set('Authorization', `Bearer ${fakeIdToken({ uid: testUid() })}`);

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      code: 'PROFILE_REQUIRED',
      message: 'Conclua o cadastro no javi-chat e aceite os termos para continuar.',
    });
  });

  it('nega o Free sem telefone verificado com 403 PHONE_NOT_VERIFIED', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ termsVersion: 'v1' });

    const response = await request(chatLikeApp())
      .post('/chat')
      .set('Authorization', `Bearer ${fakeIdToken({ uid })}`);

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      code: 'PHONE_NOT_VERIFIED',
      message: 'Confirme seu celular por SMS para usar o plano Free.',
    });
  });

  it('deixa passar o Free com e-mail e telefone verificados e perfil', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ termsVersion: 'v1' });

    const response = await request(chatLikeApp())
      .post('/chat')
      .set('Authorization', `Bearer ${fakeIdToken({ uid, phoneNumber: '+5511999990000' })}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ uid });
  });

  it('não exige telefone de plano pago', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ termsVersion: 'v1', planId: 'plus' });

    const response = await request(chatLikeApp())
      .post('/chat')
      .set('Authorization', `Bearer ${fakeIdToken({ uid })}`);

    expect(response.status).toBe(200);
  });

  it('com requirePhone: false, deixa o Free sem telefone passar (pagamentos, #10)', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ termsVersion: 'v1' });
    const app = express();
    app.post(
      '/billing',
      ...requireAiChatUser({ db, verifyIdToken: fakeVerifyIdToken, requirePhone: false }),
      (_req, res) => {
        res.json({ uid: currentUser(res).uid });
      },
    );
    app.use(errorHandler);

    const response = await request(app)
      .post('/billing')
      .set('Authorization', `Bearer ${fakeIdToken({ uid })}`);

    expect(response.status).toBe(200);
  });

  it('recusa com 409 ACCOUNT_DELETION_PENDING com exclusão pendente', async () => {
    const uid = testUid();
    await db.doc(`accountDeletions/${uid}`).set({ uid });

    const response = await request(chatLikeApp())
      .post('/chat')
      .set('Authorization', `Bearer ${fakeIdToken({ uid, phoneNumber: '+5511999990000' })}`);

    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(response.body).code).toBe('ACCOUNT_DELETION_PENDING');
  });
});

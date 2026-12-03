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
      message: 'Conclua o cadastro no ai-chat e aceite os termos para continuar.',
    });
  });

  it('deixa passar quem tem e-mail verificado e perfil', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ termsVersion: 'v1' });

    const response = await request(chatLikeApp())
      .post('/chat')
      .set('Authorization', `Bearer ${fakeIdToken({ uid })}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ uid });
  });
});

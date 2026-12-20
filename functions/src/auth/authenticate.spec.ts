import { apiErrorSchema } from '@ai-chat/shared';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../errors';
import { fakeVerifyIdToken, fakeIdToken } from '../testing/auth';
import { authenticate, currentUser, requireVerifiedEmail } from './authenticate';

function protectedApp() {
  const app = express();
  app.get('/private', authenticate(fakeVerifyIdToken), requireVerifiedEmail, (_req, res) => {
    res.json({ uid: currentUser(res).uid });
  });
  app.use(errorHandler);
  return app;
}

describe('authenticate', () => {
  it('responde 401 UNAUTHENTICATED sem o cabeçalho Authorization', async () => {
    const response = await request(protectedApp()).get('/private');

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      code: 'UNAUTHENTICATED',
      message: 'Sessão inválida ou expirada. Entre novamente.',
    });
  });

  it('responde 401 quando o cabeçalho não é Bearer', async () => {
    const response = await request(protectedApp())
      .get('/private')
      .set('Authorization', `Basic ${fakeIdToken({ uid: 'ana' })}`);

    expect(response.status).toBe(401);
    expect(apiErrorSchema.parse(response.body).code).toBe('UNAUTHENTICATED');
  });

  it('responde 401 quando o Admin SDK rejeita o token', async () => {
    const response = await request(protectedApp())
      .get('/private')
      .set('Authorization', 'Bearer token-invalido');

    expect(response.status).toBe(401);
    expect(apiErrorSchema.parse(response.body).code).toBe('UNAUTHENTICATED');
  });

  it('responde 403 EMAIL_NOT_VERIFIED quando o e-mail não foi verificado', async () => {
    const response = await request(protectedApp())
      .get('/private')
      .set('Authorization', `Bearer ${fakeIdToken({ uid: 'ana', emailVerified: false })}`);

    expect(response.status).toBe(403);
    expect(response.body).toEqual({
      code: 'EMAIL_NOT_VERIFIED',
      message: 'Confirme seu e-mail pelo link que enviamos antes de continuar.',
    });
  });

  it('deixa passar o token válido com e-mail verificado', async () => {
    const response = await request(protectedApp())
      .get('/private')
      .set('Authorization', `Bearer ${fakeIdToken({ uid: 'ana' })}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ uid: 'ana' });
  });

  it('lê o papel do javi-chat (claim javiChatRole) e ignora valores fora da lista (#10)', async () => {
    const app = express();
    app.get('/role', authenticate(fakeVerifyIdToken), (_req, res) => {
      res.json({ role: currentUser(res).role });
    });
    const roleOf = async (role?: string) =>
      (
        await request(app)
          .get('/role')
          .set('Authorization', `Bearer ${fakeIdToken({ uid: 'ana', ...(role ? { role } : {}) })}`)
      ).body as unknown;

    expect(await roleOf('admin')).toEqual({ role: 'admin' });
    expect(await roleOf('support')).toEqual({ role: 'support' });
    expect(await roleOf('owner')).toEqual({ role: null });
    expect(await roleOf()).toEqual({ role: null });
  });
});

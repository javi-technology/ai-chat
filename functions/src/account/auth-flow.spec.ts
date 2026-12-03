import { randomUUID } from 'node:crypto';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import express from 'express';
import request from 'supertest';
import { apiErrorSchema } from '@ai-chat/shared';
import { createApp } from '../app';
import { adminAuthDeps } from '../auth/admin';
import { errorHandler } from '../errors';
import { testDb } from '../testing/firestore';
import { requireAiChatUser } from './require-user';

/**
 * Fluxo completo contra o emulador do Auth, com o `verifyIdToken` real do
 * Admin SDK: cadastro → acesso negado sem verificação → verificação → login
 * → perfil e acesso liberado → exclusão.
 */
const db = testDb();
const PROJECT_ID = 'demo-ai-chat';

function emulatorUrl(path: string): string {
  const host = process.env['FIREBASE_AUTH_EMULATOR_HOST'];
  if (!host) throw new Error('Rode com o emulador do Auth (`npm test -w functions`).');
  return `http://${host}/${path}`;
}

async function identityToolkit<T>(method: string, body: object): Promise<T> {
  const response = await fetch(
    emulatorUrl(`identitytoolkit.googleapis.com/v1/accounts:${method}?key=fake-api-key`),
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  );
  if (!response.ok) throw new Error(`accounts:${method} falhou: ${String(response.status)}`);
  return (await response.json()) as T;
}

interface SignInResult {
  idToken: string;
  localId: string;
}

async function verifyEmail(email: string): Promise<void> {
  const response = await fetch(emulatorUrl(`emulator/v1/projects/${PROJECT_ID}/oobCodes`));
  const { oobCodes } = (await response.json()) as {
    oobCodes: { email: string; oobCode: string; requestType: string }[];
  };
  const code = oobCodes.find((c) => c.email === email && c.requestType === 'VERIFY_EMAIL');
  if (!code) throw new Error('código de verificação não encontrado');
  await identityToolkit('update', { oobCode: code.oobCode });
}

function app() {
  const auth = getAuth(getApps()[0]);
  const server = express();
  // Sonda no lugar de uma rota do chat (#9), protegida pela mesma cadeia.
  server.post('/chat-probe', ...requireAiChatUser({ db, ...adminAuthDeps(auth) }), (_req, res) => {
    res.json({ ok: true });
  });
  server.use(createApp({ db, ...adminAuthDeps(auth), ipHashSecret: () => randomUUID() }));
  server.use(errorHandler);
  return server;
}

beforeEach(async () => {
  await db.doc('config/legal').set({ termsVersion: 'termos-v1', privacyVersion: 'privacidade-v1' });
});

describe('fluxo de conta com o Firebase Auth', () => {
  it('nega acesso sem verificação e libera depois de verificar e entrar de novo', async () => {
    const email = `fluxo-${randomUUID()}@example.com`;
    const password = 'segredo-forte-1';
    const server = app();

    const signUp = await identityToolkit<SignInResult>('signUp', {
      email,
      password,
      returnSecureToken: true,
    });
    await identityToolkit('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: signUp.idToken });

    const denied = await request(server)
      .post('/me')
      .set('Authorization', `Bearer ${signUp.idToken}`)
      .send({ termsAccepted: true });
    expect(denied.status).toBe(403);
    expect(apiErrorSchema.parse(denied.body).code).toBe('EMAIL_NOT_VERIFIED');
    const chatDenied = await request(server)
      .post('/chat-probe')
      .set('Authorization', `Bearer ${signUp.idToken}`);
    expect(chatDenied.status).toBe(403);

    await verifyEmail(email);
    const login = await identityToolkit<SignInResult>('signInWithPassword', {
      email,
      password,
      returnSecureToken: true,
    });
    const bearer = `Bearer ${login.idToken}`;

    const beforeProfile = await request(server).post('/chat-probe').set('Authorization', bearer);
    expect(apiErrorSchema.parse(beforeProfile.body).code).toBe('PROFILE_REQUIRED');

    const created = await request(server)
      .post('/me')
      .set('Authorization', bearer)
      .send({ termsAccepted: true });
    expect(created.status).toBe(201);

    const chat = await request(server).post('/chat-probe').set('Authorization', bearer);
    expect(chat.status).toBe(200);

    const beforeDeletion = Math.floor(Date.now() / 1000) * 1000;
    const deleted = await request(server).delete('/me').set('Authorization', bearer);
    expect(deleted.status).toBe(204);
    expect((await db.doc(`users/${login.localId}`).get()).exists).toBe(false);
    // Sessões revogadas, e o login continua no Auth compartilhado (decisão da #8).
    const authUser = await getAuth(getApps()[0]).getUser(login.localId);
    expect(Date.parse(authUser.tokensValidAfterTime ?? '')).toBeGreaterThanOrEqual(beforeDeletion);
  });

  it('rejeita token inválido com o Admin SDK real', async () => {
    const response = await request(app()).get('/me').set('Authorization', 'Bearer nao-e-um-jwt');

    expect(response.status).toBe(401);
  });
});

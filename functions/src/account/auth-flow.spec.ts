import { randomUUID } from 'node:crypto';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import express from 'express';
import request from 'supertest';
import { apiErrorSchema } from '@ai-chat/shared';
import { createApp } from '../app';
import { adminAuthDeps, adminOobSender } from '../auth/admin';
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
  /** Ausente quando o Auth recusa vincular (telefone de outra conta). */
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

function randomPhone(): string {
  return `+55119${String(Math.floor(Math.random() * 1e8)).padStart(8, '0')}`;
}

/** Vincula o telefone ao usuário com o código de teste do emulador (sem SMS real). */
async function linkPhone(idToken: string, phoneNumber: string): Promise<SignInResult> {
  const { sessionInfo } = await identityToolkit<{ sessionInfo: string }>('sendVerificationCode', {
    phoneNumber,
    recaptchaToken: 'emulador',
  });
  const response = await fetch(emulatorUrl(`emulator/v1/projects/${PROJECT_ID}/verificationCodes`));
  const { verificationCodes } = (await response.json()) as {
    verificationCodes: { sessionInfo: string; code: string }[];
  };
  const code = verificationCodes.find((c) => c.sessionInfo === sessionInfo)?.code;
  if (!code) throw new Error('código de SMS não encontrado no emulador');
  return identityToolkit<SignInResult>('signInWithPhoneNumber', { sessionInfo, code, idToken });
}

async function verifiedAccount(): Promise<SignInResult> {
  const email = `conta-${randomUUID()}@example.com`;
  const password = 'segredo-forte-1';
  await identityToolkit('signUp', { email, password, returnSecureToken: true });
  const signUp = await identityToolkit<SignInResult>('signInWithPassword', {
    email,
    password,
    returnSecureToken: true,
  });
  await identityToolkit('sendOobCode', { requestType: 'VERIFY_EMAIL', idToken: signUp.idToken });
  await verifyEmail(email);
  return identityToolkit<SignInResult>('signInWithPassword', {
    email,
    password,
    returnSecureToken: true,
  });
}

function app() {
  const auth = getAuth(getApps()[0]);
  const server = express();
  // Sonda no lugar de uma rota do chat (#9), protegida pela mesma cadeia.
  server.post('/chat-probe', ...requireAiChatUser({ db, ...adminAuthDeps(auth) }), (_req, res) => {
    res.json({ ok: true });
  });
  server.use(
    createApp({
      db,
      ...adminAuthDeps(auth),
      ipHashSecret: () => randomUUID(),
      openrouterApiKey: () => 'sk-test',
      safetyApiKey: () => 'sk-safety-test',
      sendOobEmail: adminOobSender(() => PROJECT_ID),
    }),
  );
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

    const withoutPhone = await request(server).post('/chat-probe').set('Authorization', bearer);
    expect(apiErrorSchema.parse(withoutPhone.body).code).toBe('PHONE_NOT_VERIFIED');

    const linked = await linkPhone(login.idToken, randomPhone());
    const chat = await request(server)
      .post('/chat-probe')
      .set('Authorization', `Bearer ${linked.idToken}`);
    expect(chat.status).toBe(200);

    // Espera para a revogação, se houvesse, valer para o token já emitido.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const deleted = await request(server).delete('/me').set('Authorization', bearer);
    expect(deleted.status).toBe(204);
    expect((await db.doc(`users/${login.localId}`).get()).exists).toBe(false);
    // O login continua no Auth compartilhado e as sessões dos outros apps
    // seguem válidas: o mesmo token ainda autentica (decisão da #8).
    const afterDeletion = await request(server).get('/me').set('Authorization', bearer);
    expect(afterDeletion.status).toBe(404);
  });

  it('não deixa o mesmo telefone em duas contas (regra contra múltiplas contas)', async () => {
    const phone = randomPhone();
    const first = await verifiedAccount();
    await linkPhone(first.idToken, phone);
    const second = await verifiedAccount();

    const attempt = await linkPhone(second.idToken, phone);

    // O Auth não vincula: devolve só uma prova temporária, sem token novo
    // (o SDK web transforma isso em auth/credential-already-in-use).
    expect(attempt.idToken).toBeUndefined();
    const secondUser = await getAuth(getApps()[0]).getUser(second.localId);
    expect(secondUser.phoneNumber).toBeUndefined();
  });

  it('recusa com 401 UNAUTHENTICATED o token de sessão revogada', async () => {
    const account = await verifiedAccount();
    const auth = getAuth(getApps()[0]);
    // O emulador compara a revogação com a emissão do token em segundos inteiros.
    await new Promise((resolve) => setTimeout(resolve, 1100));
    await auth.revokeRefreshTokens(account.localId);

    const response = await request(app())
      .get('/me')
      .set('Authorization', `Bearer ${account.idToken}`);

    expect(response.status).toBe(401);
    expect(apiErrorSchema.parse(response.body).code).toBe('UNAUTHENTICATED');
  });

  it('pede pela chatApi o e-mail de nova senha e o reenvio da verificação', async () => {
    const email = `oob-${randomUUID()}@example.com`;
    const signUp = await identityToolkit<SignInResult>('signUp', {
      email,
      password: 'segredo-forte-1',
      returnSecureToken: true,
    });
    const server = app();

    const reset = await request(server).post('/auth/password-reset').send({ email });
    const resend = await request(server)
      .post('/auth/verification-email')
      .set('Authorization', `Bearer ${signUp.idToken}`);

    expect(reset.status).toBe(204);
    expect(resend.status).toBe(204);
    const response = await fetch(emulatorUrl(`emulator/v1/projects/${PROJECT_ID}/oobCodes`));
    const { oobCodes } = (await response.json()) as {
      oobCodes: { email: string; requestType: string }[];
    };
    const types = oobCodes.filter((c) => c.email === email).map((c) => c.requestType);
    expect(types).toEqual(expect.arrayContaining(['PASSWORD_RESET', 'VERIFY_EMAIL']));
  });

  it('rejeita token inválido com o Admin SDK real', async () => {
    const response = await request(app()).get('/me').set('Authorization', 'Bearer nao-e-um-jwt');

    expect(response.status).toBe(401);
  });
});

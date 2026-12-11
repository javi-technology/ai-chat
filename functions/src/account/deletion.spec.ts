import request from 'supertest';
import { apiErrorSchema } from '@ai-chat/shared';
import { createApp, type AppDeps } from '../app';
import { completePendingDeletions } from './deletion';
import { creditTopUp } from '../billing/credits';
import { reserve } from '../billing/reservation';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { ledgerSum, seedConversionRate, testDb, testUid } from '../testing/firestore';

const db = testDb();
const NOW = new Date('2026-12-03T12:00:00.000Z');
const NOW_SECONDS = Math.floor(NOW.getTime() / 1000);

function deps(overrides: Partial<AppDeps> = {}): AppDeps {
  return {
    db,
    verifyIdToken: fakeVerifyIdToken,
    ipHashSecret: () => 'segredo-de-teste',
    sendOobEmail: () => Promise.resolve(),
    openrouterApiKey: () => 'sk-test',
    safetyApiKey: () => 'sk-safety-test',
    now: () => NOW,
    ...overrides,
  };
}

/** Login feito `secondsAgo` segundos antes de NOW. */
function bearer(uid: string, secondsAgo = 60, emailVerified = true): string {
  return `Bearer ${fakeIdToken({ uid, emailVerified, authTime: NOW_SECONDS - secondsAgo })}`;
}

/** Usuário completo: perfil, carteira com ledger e uma conversa com mensagens. */
async function seedUser(): Promise<string> {
  const uid = testUid();
  await db.doc(`users/${uid}`).set({ termsVersion: 'v1', privacyVersion: 'v1' });
  await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 1_000 });
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid, title: 'Receita de bolo' });
  await conversation.collection('messages').doc('m1').set({ role: 'user', text: 'Oi' });
  return uid;
}

async function exists(path: string): Promise<boolean> {
  return (await db.doc(path).get()).exists;
}

async function conversationsOf(uid: string) {
  return (await db.collection('conversations').where('uid', '==', uid).get()).docs;
}

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

describe('DELETE /me', () => {
  it('responde 401 sem autenticação', async () => {
    const response = await request(createApp(deps())).delete('/me');

    expect(response.status).toBe(401);
  });

  it('exige login recente: 401 RECENT_LOGIN_REQUIRED com login há mais de 5 minutos', async () => {
    const uid = await seedUser();

    const response = await request(createApp(deps()))
      .delete('/me')
      .set('Authorization', bearer(uid, 5 * 60 + 1));

    expect(response.status).toBe(401);
    expect(response.body).toEqual({
      code: 'RECENT_LOGIN_REQUIRED',
      message: 'Por segurança, confirme seu login de novo para excluir a conta.',
    });
    expect(await exists(`users/${uid}`)).toBe(true);
  });

  it('aceita login de exatamente 5 minutos atrás', async () => {
    const uid = await seedUser();

    const response = await request(createApp(deps()))
      .delete('/me')
      .set('Authorization', bearer(uid, 5 * 60));

    expect(response.status).toBe(204);
  });

  it('apaga perfil, carteira, conversas e mensagens, mantém o ledger', async () => {
    const uid = await seedUser();
    const [conversation] = await conversationsOf(uid);
    if (!conversation) throw new Error('conversa não semeada');
    const appDeps = deps();

    const response = await request(createApp(appDeps))
      .delete('/me')
      .set('Authorization', bearer(uid));

    expect(response.status).toBe(204);
    expect(await exists(`users/${uid}`)).toBe(false);
    expect(await exists(`wallets/${uid}`)).toBe(false);
    expect(await conversationsOf(uid)).toHaveLength(0);
    expect(await exists(`conversations/${conversation.id}/messages/m1`)).toBe(false);
    const ledger = await db.collection(`users/${uid}/ledger`).get();
    expect(ledger.docs.map((entry) => entry.get('type') as string).sort()).toEqual([
      'account_closure',
      'top_up',
    ]);
    expect(await ledgerSum(db, uid)).toBe(0);
  });

  it('não mexe nos dados de outro usuário', async () => {
    const uid = await seedUser();
    const other = await seedUser();

    await request(createApp(deps())).delete('/me').set('Authorization', bearer(uid));

    expect(await exists(`users/${other}`)).toBe(true);
    expect(await exists(`wallets/${other}`)).toBe(true);
    expect(await conversationsOf(other)).toHaveLength(1);
  });

  it('permite excluir mesmo com e-mail não verificado (direito de eliminação)', async () => {
    const uid = await seedUser();

    const response = await request(createApp(deps()))
      .delete('/me')
      .set('Authorization', bearer(uid, 60, false));

    expect(response.status).toBe(204);
    expect(await exists(`users/${uid}`)).toBe(false);
  });

  it('é idempotente: repetir a exclusão responde 204', async () => {
    const uid = await seedUser();
    const app = createApp(deps());
    await request(app).delete('/me').set('Authorization', bearer(uid));

    const response = await request(app).delete('/me').set('Authorization', bearer(uid));

    expect(response.status).toBe(204);
  });

  it('recusa com 409 ACCOUNT_DELETION_BLOCKED e não apaga nada com mensagem em andamento', async () => {
    const uid = await seedUser();
    await reserve(db, {
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      alternatives: [],
      now: NOW,
    });
    const appDeps = deps();

    const response = await request(createApp(appDeps))
      .delete('/me')
      .set('Authorization', bearer(uid));

    expect(response.status).toBe(409);
    expect(apiErrorSchema.parse(response.body)).toEqual({
      code: 'ACCOUNT_DELETION_BLOCKED',
      message: 'Há uma mensagem sendo processada. Tente excluir a conta de novo em instantes.',
    });
    expect(await exists(`users/${uid}`)).toBe(true);
    expect(await conversationsOf(uid)).toHaveLength(1);
  });
});

describe('exclusão que falha no meio', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function failedDeletion(): Promise<string> {
    const uid = await seedUser();
    vi.spyOn(db, 'recursiveDelete').mockRejectedValueOnce(new Error('falha simulada'));
    const response = await request(createApp(deps()))
      .delete('/me')
      .set('Authorization', bearer(uid));
    expect(response.status).toBe(500);
    return uid;
  }

  it('deixa o marcador accountDeletions/{uid} junto com perfil e carteira já apagados', async () => {
    const uid = await failedDeletion();

    expect(await exists(`accountDeletions/${uid}`)).toBe(true);
    expect(await exists(`users/${uid}`)).toBe(false);
    expect(await exists(`wallets/${uid}`)).toBe(false);
    expect(await conversationsOf(uid)).toHaveLength(1);
  });

  it('recusa o recadastro com 409 ACCOUNT_DELETION_PENDING enquanto houver marcador', async () => {
    const uid = await failedDeletion();
    await db.doc('config/legal').set({ termsVersion: 'v1', privacyVersion: 'v1' });

    const response = await request(createApp(deps()))
      .post('/me')
      .set('Authorization', bearer(uid))
      .send({ termsAccepted: true });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({
      code: 'ACCOUNT_DELETION_PENDING',
      message:
        'A exclusão da sua conta ainda está sendo concluída. Tente de novo em alguns minutos.',
    });
    expect(await exists(`users/${uid}`)).toBe(false);
  });

  it('repetir o DELETE /me conclui a exclusão e apaga o marcador', async () => {
    const uid = await failedDeletion();

    const response = await request(createApp(deps()))
      .delete('/me')
      .set('Authorization', bearer(uid));

    expect(response.status).toBe(204);
    expect(await conversationsOf(uid)).toHaveLength(0);
    expect(await exists(`accountDeletions/${uid}`)).toBe(false);
  });

  it('a rodada agendada conclui as exclusões pendentes e apaga o marcador no fim', async () => {
    const uid = await failedDeletion();

    await completePendingDeletions(db);

    expect(await conversationsOf(uid)).toHaveLength(0);
    expect(await exists(`accountDeletions/${uid}`)).toBe(false);
  });

  it('a rodada agendada percorre os marcadores em páginas até o fim', async () => {
    const uids = [await failedDeletion(), await failedDeletion(), await failedDeletion()];

    await completePendingDeletions(db, { batchSize: 1 });

    for (const uid of uids) {
      expect(await conversationsOf(uid)).toHaveLength(0);
      expect(await exists(`accountDeletions/${uid}`)).toBe(false);
    }
  });

  it('a exclusão bem-sucedida não deixa marcador', async () => {
    const uid = await seedUser();

    await request(createApp(deps())).delete('/me').set('Authorization', bearer(uid));

    expect(await exists(`accountDeletions/${uid}`)).toBe(false);
  });
});

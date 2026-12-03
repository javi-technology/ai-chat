import { appendUserMessage, createConversation } from './conversations';
import { testDb, testUid } from '../testing/firestore';

const db = testDb();
const NOW = new Date('2026-12-03T15:00:00Z');
const MESSAGE = { content: 'Olá', requestId: 'req-1', modelId: 'm1' };

/** Simula a requisição que passou do `requireAiChatUser` logo antes da exclusão. */
describe('corrida com a exclusão de conta', () => {
  it('createConversation recusa sem perfil (conta excluída) e não grava nada', async () => {
    const uid = testUid();

    await expect(createConversation(db, uid, 'Título', NOW)).rejects.toMatchObject({
      status: 403,
      code: 'PROFILE_REQUIRED',
    });
    const left = await db.collection('conversations').where('uid', '==', uid).get();
    expect(left.empty).toBe(true);
  });

  it('createConversation recusa com a exclusão pendente (marcador)', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    await db.doc(`accountDeletions/${uid}`).set({ uid });

    await expect(createConversation(db, uid, 'Título', NOW)).rejects.toMatchObject({
      status: 409,
      code: 'ACCOUNT_DELETION_PENDING',
    });
  });

  it('appendUserMessage recusa depois da exclusão e não grava a mensagem', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    const id = await createConversation(db, uid, 'Título', NOW);
    await db.doc(`accountDeletions/${uid}`).set({ uid });

    await expect(appendUserMessage(db, uid, id, MESSAGE, NOW)).rejects.toMatchObject({
      code: 'ACCOUNT_DELETION_PENDING',
    });
    expect((await db.collection(`conversations/${id}/messages`).get()).empty).toBe(true);

    await db.doc(`accountDeletions/${uid}`).delete();
    await db.doc(`users/${uid}`).delete();
    await expect(appendUserMessage(db, uid, id, MESSAGE, NOW)).rejects.toMatchObject({
      code: 'PROFILE_REQUIRED',
    });
  });

  it('com perfil e sem marcador, grava normalmente', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    const id = await createConversation(db, uid, 'Título', NOW);

    await expect(appendUserMessage(db, uid, id, MESSAGE, NOW)).resolves.toMatchObject({
      assistantPosition: 1,
    });
  });
});

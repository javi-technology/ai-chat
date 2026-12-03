import { appendUserMessage } from './conversations';
import { testDb, testUid } from '../testing/firestore';

const db = testDb();
const NOW = new Date('2026-12-03T15:00:00Z');
const MESSAGE = { content: 'Olá', requestId: 'req-1', modelId: 'm1' };

async function existingConversation(uid: string): Promise<string> {
  const ref = db.collection('conversations').doc();
  await ref.set({ uid, title: 'Título', messageCount: 0 });
  return ref.id;
}

async function conversationsOf(uid: string) {
  return (await db.collection('conversations').where('uid', '==', uid).get()).docs;
}

describe('appendUserMessage sem conversa', () => {
  it('cria a conversa na mesma transação, com o título da primeira mensagem', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });

    const slots = await appendUserMessage(
      db,
      uid,
      null,
      { ...MESSAGE, content: 'Como faço\num bolo?' },
      NOW,
    );

    const [conversation, ...others] = await conversationsOf(uid);
    expect(others).toEqual([]);
    expect(conversation?.id).toBe(slots.conversationId);
    expect(conversation?.data()).toMatchObject({
      uid,
      title: 'Como faço um bolo?',
      messageCount: 2,
    });
    const messages = await db.collection(`conversations/${slots.conversationId}/messages`).get();
    expect(messages.docs.map((doc): unknown => doc.get('content'))).toEqual([
      'Como faço\num bolo?',
    ]);
    expect(slots.assistantPosition).toBe(1);
  });

  it('com a exclusão pendente, não cria conversa', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    await db.doc(`accountDeletions/${uid}`).set({ uid });

    await expect(appendUserMessage(db, uid, null, MESSAGE, NOW)).rejects.toMatchObject({
      code: 'ACCOUNT_DELETION_PENDING',
    });
    expect(await conversationsOf(uid)).toEqual([]);
  });
});

/** Simula a requisição que passou do `requireAiChatUser` logo antes da exclusão. */
describe('corrida com a exclusão de conta', () => {
  it('appendUserMessage recusa depois da exclusão e não grava a mensagem', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    const id = await existingConversation(uid);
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
    const id = await existingConversation(uid);

    await expect(appendUserMessage(db, uid, id, MESSAGE, NOW)).resolves.toMatchObject({
      conversationId: id,
      assistantPosition: 1,
    });
  });
});

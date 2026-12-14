import { appendUserMessage, attachmentDataUrls, deleteConversation } from './conversations';
import { testDb, testUid } from '../testing/firestore';
import { jpegDataUrl, pngDataUrl } from '../testing/images';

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

describe('anexos de imagem (#83)', () => {
  const image = {
    dataUrl: jpegDataUrl(),
    mimeType: 'image/jpeg' as const,
    width: 800,
    height: 600,
  };

  it('grava a imagem em attachments/{id} e só a referência na mensagem', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    const id = await existingConversation(uid);

    const slots = await appendUserMessage(db, uid, id, { ...MESSAGE, images: [image] }, NOW);

    const message = await db.doc(`conversations/${id}/messages/${slots.userMessageId}`).get();
    const attachments = message.get('attachments') as { id: string }[];
    expect(attachments).toEqual([
      { id: expect.any(String) as string, mimeType: 'image/jpeg', width: 800, height: 600 },
    ]);
    expect(message.data()).not.toHaveProperty('images');
    const stored = await db
      .doc(`conversations/${id}/attachments/${attachments[0]?.id ?? ''}`)
      .get();
    expect(stored.data()).toMatchObject({
      dataUrl: image.dataUrl,
      mimeType: 'image/jpeg',
      width: 800,
      height: 600,
      messageId: slots.userMessageId,
    });
  });

  it('mensagem só de texto não ganha campo attachments', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    const id = await existingConversation(uid);

    const slots = await appendUserMessage(db, uid, id, MESSAGE, NOW);

    const message = await db.doc(`conversations/${id}/messages/${slots.userMessageId}`).get();
    expect(message.data()).not.toHaveProperty('attachments');
  });

  it('conversa nova só com imagem ganha o título "Imagem"', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });

    const slots = await appendUserMessage(
      db,
      uid,
      null,
      { ...MESSAGE, content: '', images: [image] },
      NOW,
    );

    expect((await db.doc(`conversations/${slots.conversationId}`).get()).get('title')).toBe(
      'Imagem',
    );
  });

  it('attachmentDataUrls lê os data URLs pelos ids, na ordem pedida', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    const id = await existingConversation(uid);
    const second = { ...image, dataUrl: pngDataUrl(), mimeType: 'image/png' as const };
    const a = await appendUserMessage(db, uid, id, { ...MESSAGE, images: [image] }, NOW);
    const b = await appendUserMessage(db, uid, id, { ...MESSAGE, images: [second] }, NOW);
    const idOf = async (messageId: string) =>
      (
        (await db.doc(`conversations/${id}/messages/${messageId}`).get()).get('attachments') as {
          id: string;
        }[]
      )[0]?.id ?? '';
    const ids = [await idOf(b.userMessageId), await idOf(a.userMessageId)];

    const urls = await attachmentDataUrls(db, id, ids);

    expect([urls.get(ids[0] ?? ''), urls.get(ids[1] ?? '')]).toEqual([
      second.dataUrl,
      image.dataUrl,
    ]);
    expect((await attachmentDataUrls(db, id, ['nao-existe'])).size).toBe(0);
  });

  it('apagar a conversa apaga os anexos junto', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    const id = await existingConversation(uid);
    await appendUserMessage(db, uid, id, { ...MESSAGE, images: [image] }, NOW);

    await deleteConversation(db, uid, id);

    expect((await db.collection(`conversations/${id}/attachments`).get()).empty).toBe(true);
  });
});

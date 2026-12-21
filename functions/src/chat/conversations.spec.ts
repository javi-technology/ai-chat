import { appendUserMessage, deleteConversation, requireUnsentMessage } from './conversations';
import { testDb, testUid } from '../testing/firestore';
import { jpegDataUrl } from '../testing/images';
import { testImageStore } from '../testing/storage';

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

  it('apagar a conversa apaga os anexos junto', async () => {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    const id = await existingConversation(uid);
    await appendUserMessage(db, uid, id, { ...MESSAGE, images: [image] }, NOW);

    await deleteConversation(db, testImageStore(), uid, id);

    expect((await db.collection(`conversations/${id}/attachments`).get()).empty).toBe(true);
  });
});

describe('chave de idempotência do envio (#123)', () => {
  const KEY = '7d3c1b2a-9e8f-4a6b-8c5d-1e2f3a4b5c6d';

  async function activeUser(): Promise<string> {
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'free' });
    return uid;
  }

  async function userMessagesOf(conversationId: string) {
    return (await db.collection(`conversations/${conversationId}/messages`).get()).docs;
  }

  it('em conversa existente, a mesma chave não grava a mensagem duas vezes', async () => {
    const uid = await activeUser();
    const conversationId = await existingConversation(uid);
    const message = { ...MESSAGE, idempotencyKey: KEY };
    await appendUserMessage(db, uid, conversationId, message, NOW);

    await expect(
      appendUserMessage(db, uid, conversationId, { ...message, requestId: 'req-2' }, NOW),
    ).rejects.toMatchObject({
      status: 409,
      code: 'MESSAGE_ALREADY_SENT',
      details: { conversationId },
    });
    expect(await userMessagesOf(conversationId)).toHaveLength(1);
    expect((await db.doc(`conversations/${conversationId}`).get()).get('messageCount')).toBe(2);
  });

  it('em chat novo, a mesma chave não cria segunda conversa e aponta a primeira', async () => {
    const uid = await activeUser();
    const message = { ...MESSAGE, idempotencyKey: KEY };
    const first = await appendUserMessage(db, uid, null, message, NOW);

    await expect(
      appendUserMessage(db, uid, null, { ...message, requestId: 'req-2' }, NOW),
    ).rejects.toMatchObject({
      code: 'MESSAGE_ALREADY_SENT',
      details: { conversationId: first.conversationId },
    });
    const conversations = await conversationsOf(uid);
    expect(conversations.map((doc) => doc.id)).toEqual([first.conversationId]);
    expect(await userMessagesOf(first.conversationId)).toHaveLength(1);
  });

  it.each([
    ['chat novo', false],
    ['conversa existente', true],
  ])('dois envios concorrentes com a mesma chave gravam uma vez só (%s)', async (_, existing) => {
    const uid = await activeUser();
    const conversationId = existing ? await existingConversation(uid) : null;
    const message = { ...MESSAGE, idempotencyKey: KEY };

    const results = await Promise.allSettled([
      appendUserMessage(db, uid, conversationId, message, NOW),
      appendUserMessage(db, uid, conversationId, { ...message, requestId: 'req-2' }, NOW),
    ]);

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(rejected.map((r) => (r.reason as { code?: unknown }).code)).toEqual([
      'MESSAGE_ALREADY_SENT',
    ]);
    const [conversation, ...others] = await conversationsOf(uid);
    expect(others).toEqual([]);
    expect(await userMessagesOf(String(conversation?.id))).toHaveLength(1);
  });

  it('chaves diferentes gravam mensagens diferentes', async () => {
    const uid = await activeUser();
    const conversationId = await existingConversation(uid);

    await appendUserMessage(db, uid, conversationId, { ...MESSAGE, idempotencyKey: KEY }, NOW);
    await appendUserMessage(
      db,
      uid,
      conversationId,
      { ...MESSAGE, idempotencyKey: 'aa3c1b2a-9e8f-4a6b-8c5d-1e2f3a4b5c6d' },
      NOW,
    );

    expect(await userMessagesOf(conversationId)).toHaveLength(2);
  });

  it('a mesma chave de outro usuário não colide', async () => {
    const [a, b] = [await activeUser(), await activeUser()];
    const message = { ...MESSAGE, idempotencyKey: KEY };

    const first = await appendUserMessage(db, a, null, message, NOW);
    const second = await appendUserMessage(db, b, null, message, NOW);

    expect(second.conversationId).not.toBe(first.conversationId);
  });

  describe('requireUnsentMessage', () => {
    it('passa quando a chave ainda não gravou nada', async () => {
      const uid = await activeUser();
      const conversationId = await existingConversation(uid);

      await expect(requireUnsentMessage(db, uid, conversationId, KEY)).resolves.toBeUndefined();
      await expect(requireUnsentMessage(db, uid, null, KEY)).resolves.toBeUndefined();
    });

    it('recusa com a conversa quando a chave já gravou (conversa existente e chat novo)', async () => {
      const uid = await activeUser();
      const conversationId = await existingConversation(uid);
      const message = { ...MESSAGE, idempotencyKey: KEY };
      await appendUserMessage(db, uid, conversationId, message, NOW);
      const created = await appendUserMessage(db, uid, null, message, NOW);

      await expect(requireUnsentMessage(db, uid, conversationId, KEY)).rejects.toMatchObject({
        code: 'MESSAGE_ALREADY_SENT',
        details: { conversationId },
      });
      await expect(requireUnsentMessage(db, uid, null, KEY)).rejects.toMatchObject({
        code: 'MESSAGE_ALREADY_SENT',
        details: { conversationId: created.conversationId },
      });
    });

    it('sem chave (cliente antigo), não confere nada', async () => {
      const uid = await activeUser();

      await expect(requireUnsentMessage(db, uid, null, undefined)).resolves.toBeUndefined();
    });
  });
});

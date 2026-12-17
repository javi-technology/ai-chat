import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { streamEventSchema, type StreamEvent } from '@ai-chat/shared';
import { readWallet } from '../billing/credits';
import { BROWSER_UA, chatApp, chatUser, seedChat, userCostUsd } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { contentChunk, sseResponse, usageChunk } from '../testing/openrouter';

// Só a gravação da resposta falha; o resto do módulo é o real.
vi.mock('./conversations', async (importOriginal) => {
  const original = await importOriginal<typeof import('./conversations')>();
  return {
    ...original,
    saveAssistantMessage: vi.fn(() => Promise.reject(new Error('firestore indisponível'))),
  };
});

const db = testDb();

function parseEvents(text: string): StreamEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.startsWith('data: '))
    .map((block) => streamEventSchema.parse(JSON.parse(block.slice(6))));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('falha ao gravar a resposta', () => {
  it('cobra mesmo assim e manda o evento de erro ao cliente, logando só requestId, nome e código', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const modelId = await seedChat(db);
    const { uid, auth } = await chatUser(db);
    const conversation = db.collection('conversations').doc();
    await conversation.set({ uid, title: 'Teste', messageCount: 0 });
    const fetch = vi
      .fn<typeof globalThis.fetch>()
      .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))]));
    const requestId = randomUUID();

    const response = await request(chatApp(db, { fetch }))
      .post(`/conversations/${conversation.id}/messages`)
      .set('Authorization', auth)
      .set('User-Agent', BROWSER_UA)
      .send({ requestId, modelId, content: 'Olá' });

    expect(response.status).toBe(200);
    expect(parseEvents(response.text).at(-1)).toEqual({
      type: 'error',
      code: 'MESSAGE_NOT_SAVED',
      message: 'A resposta não pôde ser salva no histórico. Tente de novo.',
    });
    expect((await db.doc(`reservations/${uid}_${requestId}`).get()).get('status')).toBe('settled');
    expect((await readWallet(db, uid)).franchiseMicropoints).toBe(1_000_000 - 150);
    expect(error).toHaveBeenCalledWith('chat.assistant_message_not_saved', {
      requestId,
      errorName: 'Error',
      errorCode: null,
    });
  });
});

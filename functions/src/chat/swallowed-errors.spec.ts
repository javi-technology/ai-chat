import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { BROWSER_UA, chatApp, chatUser, seedChat, userCostUsd } from '../testing/chat';
import { testDb } from '../testing/firestore';
import { contentChunk, sseResponse, usageChunk } from '../testing/openrouter';

const failing = vi.hoisted(() => ({ append: false, settle: false }));
/** Erro com texto que não pode ir ao log. */
const firestoreError = () => Object.assign(new Error('TEXTO-PRIVADO'), { code: 14 });

vi.mock('./conversations', async (importOriginal) => {
  const original = await importOriginal<typeof import('./conversations')>();
  return {
    ...original,
    appendUserMessage: vi.fn((...args: Parameters<typeof original.appendUserMessage>) =>
      failing.append ? Promise.reject(firestoreError()) : original.appendUserMessage(...args),
    ),
  };
});
vi.mock('../billing/settlement', async (importOriginal) => {
  const original = await importOriginal<typeof import('../billing/settlement')>();
  return {
    ...original,
    settle: vi.fn((...args: Parameters<typeof original.settle>) =>
      failing.settle ? Promise.reject(firestoreError()) : original.settle(...args),
    ),
  };
});

const db = testDb();

async function send() {
  const modelId = await seedChat(db);
  const { uid, auth } = await chatUser(db);
  const requestId = randomUUID();
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(sseResponse([contentChunk('Oi'), ...usageChunk(userCostUsd(150))]));
  const response = await request(chatApp(db, { fetch }))
    .post('/messages')
    .set('Authorization', auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId, modelId, content: 'Olá' });
  const reservation = await db.doc(`reservations/${uid}_${requestId}`).get();
  return { response, requestId, reservationStatus: reservation.get('status') as unknown };
}

afterEach(() => {
  failing.append = false;
  failing.settle = false;
  vi.restoreAllMocks();
});

describe('erro capturado no envio vai ao log sem a mensagem (#104)', () => {
  it('falha ao gravar a mensagem do usuário: 503, reserva liberada e motivo no log', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    failing.append = true;

    const { response, requestId, reservationStatus } = await send();

    expect(response.status).toBe(503);
    expect(reservationStatus).toBe('released');
    expect(error).toHaveBeenCalledWith('chat.open_failed', {
      requestId,
      errorName: 'Error',
      errorCode: 14,
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain('TEXTO-PRIVADO');
  });

  it('falha no acerto: reserva fica pendente e o motivo vai ao log', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    failing.settle = true;

    const { requestId, reservationStatus } = await send();

    expect(reservationStatus).toBe('pending_cost');
    expect(error).toHaveBeenCalledWith('chat.settle_failed', {
      requestId,
      errorName: 'Error',
      errorCode: 14,
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain('TEXTO-PRIVADO');
  });
});

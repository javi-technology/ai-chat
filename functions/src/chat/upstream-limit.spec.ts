import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import { readWallet } from '../billing/credits';
import { BROWSER_UA, chatApp, chatUser, seedChat } from '../testing/chat';
import { testDb } from '../testing/firestore';

/**
 * Recusa 402/403 da OpenRouter na abertura do chat (#11): limite de gasto é
 * falha do serviço, moderação é conteúdo bloqueado. Nos dois, a reserva volta
 * inteira e nada é gravado nem cobrado.
 */
const db = testDb();

afterEach(() => {
  vi.restoreAllMocks();
});

function refusal(status: number, metadata: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ error: { code: status, message: 'TEXTO', metadata } }), {
    status,
  });
}

describe('402 e 403 da OpenRouter no envio (#11)', () => {
  it.each([
    ['403 da chave', 403, { limit_source: 'openrouter_key_limit' }, 503, 'SERVICE_UNAVAILABLE'],
    ['402 da chave', 402, { limit_source: 'openrouter_key_limit' }, 503, 'SERVICE_UNAVAILABLE'],
    [
      '403 do workspace',
      403,
      { limit_source: 'openrouter_workspace_budget' },
      503,
      'SERVICE_UNAVAILABLE',
    ],
    [
      '403 do guardrail',
      403,
      { limit_source: 'openrouter_guardrail_budget' },
      503,
      'SERVICE_UNAVAILABLE',
    ],
    ['403 de moderação', 403, { error_type: 'content_policy_violation' }, 422, 'CONTENT_BLOCKED'],
  ] as const)(
    '%s: responde o código certo e libera a reserva',
    async (_name, upstream, metadata, status, code) => {
      vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      vi.spyOn(logger, 'error').mockImplementation(() => undefined);
      const modelId = await seedChat(db);
      const { uid, auth } = await chatUser(db);
      const requestId = randomUUID();

      const response = await request(
        chatApp(db, { fetch: () => Promise.resolve(refusal(upstream, metadata)) }),
      )
        .post('/messages')
        .set('Authorization', auth)
        .set('User-Agent', BROWSER_UA)
        .send({ requestId, modelId, content: 'Olá' });

      expect(response.status).toBe(status);
      expect(response.body).toMatchObject({ code });
      expect(response.text).not.toContain('TEXTO');
      const reservation = await db.doc(`reservations/${uid}_${requestId}`).get();
      expect(reservation.get('status')).toBe('released');
      expect((await readWallet(db, uid)).heldMicropoints).toBe(0);
      expect((await db.doc(`users/${uid}/ledger/${requestId}_usage`).get()).exists).toBe(false);
      expect((await db.collection('conversations').where('uid', '==', uid).get()).size).toBe(0);
    },
  );
});

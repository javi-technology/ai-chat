import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { catalogResponseSchema } from '@ai-chat/shared';
import { chatApp, chatUser, seedChat, TEST_PLAN, testModel } from '../testing/chat';
import { testDb } from '../testing/firestore';

// Contadores das leituras do catálogo e do fator; o resto é o real.
const reads = vi.hoisted(() => ({ models: 0, rate: 0 }));

vi.mock('../catalog/catalog', async (importOriginal) => {
  const original = await importOriginal<typeof import('../catalog/catalog')>();
  return {
    ...original,
    listModels: vi.fn((...args: Parameters<typeof original.listModels>) => {
      reads.models += 1;
      return original.listModels(...args);
    }),
  };
});

vi.mock('../billing/conversion-rate', async (importOriginal) => {
  const original = await importOriginal<typeof import('../billing/conversion-rate')>();
  return {
    ...original,
    readCurrentConversionRate: vi.fn(
      (...args: Parameters<typeof original.readCurrentConversionRate>) => {
        reads.rate += 1;
        return original.readCurrentConversionRate(...args);
      },
    ),
  };
});

const db = testDb();
const NOW = new Date('2026-12-03T18:00:00Z');

describe('GET /catalog lê o catálogo e o fator uma vez só (#92, revisão)', () => {
  it.each([
    ['assinante com saldo', 50_000_000],
    ['assinante zerado', 0],
  ])('%s: uma leitura de models e uma do fator além da franquia', async (_, allowance) => {
    await seedChat(db);
    const planModelId = `plus-${randomUUID()}`;
    await db.doc(`models/${planModelId}`).set(testModel());
    await db
      .doc('plans/plus')
      .set({ ...TEST_PLAN, allowanceNanoUsd: allowance, models: { gpt: planModelId } });
    const user = await chatUser(db, 'plus');
    reads.models = 0;
    reads.rate = 0;

    const response = await request(chatApp(db, { now: () => NOW }))
      .get('/catalog')
      .set('Authorization', user.auth);

    expect(response.status).toBe(200);
    catalogResponseSchema.parse(response.body);
    // A franquia (creditAllowance) lê o fator na própria transação.
    expect(reads).toEqual({ models: 1, rate: 2 });
  });
});

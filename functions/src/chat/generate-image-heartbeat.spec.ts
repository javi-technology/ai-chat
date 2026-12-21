import { randomUUID } from 'node:crypto';
import { logger } from 'firebase-functions';
import request from 'supertest';
import {
  BROWSER_UA,
  chatApp,
  chatUser,
  seedChat,
  seedImageModel,
  TEST_PLAN,
} from '../testing/chat';
import { testDb } from '../testing/firestore';
import { fakeClassifier } from '../testing/safety';
import { testImageStore } from '../testing/storage';
import { creditTopUp } from '../billing/credits';

/**
 * Heartbeat da geração de imagem (#126): o timer é limpo mesmo quando o
 * fechamento do custo lança. Arquivo à parte porque simula a reconciliação.
 */
const failRelease = vi.hoisted(() => ({ on: false }));

vi.mock('../billing/reconciliation', async (importOriginal) => {
  const original = await importOriginal<typeof import('../billing/reconciliation')>();
  return {
    ...original,
    releaseReservation: (...args: Parameters<typeof original.releaseReservation>) => {
      if (failRelease.on) return Promise.reject(new Error('Firestore fora do ar.'));
      return original.releaseReservation(...args);
    },
  };
});

const db = testDb();

beforeEach(() => {
  vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  vi.spyOn(logger, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  failRelease.on = false;
  vi.restoreAllMocks();
});

it('closeImageCost lança depois do start: o heartbeat é limpo mesmo assim', async () => {
  const textModelId = await seedChat(db, { plan: TEST_PLAN });
  await db.doc('plans/plus').set({ ...TEST_PLAN, models: { gpt: textModelId } });
  const imageModelId = await seedImageModel(db);
  const user = await chatUser(db, 'plus');
  await creditTopUp(db, { uid: user.uid, eventId: `evt-${randomUUID()}`, micropoints: 5_000_000 });
  const conversation = db.collection('conversations').doc();
  await conversation.set({ uid: user.uid, title: 'Teste', messageCount: 0 });
  const setSpy = vi.spyOn(globalThis, 'setInterval');
  const clearSpy = vi.spyOn(globalThis, 'clearInterval');
  failRelease.on = true;
  const target = chatApp(db, {
    // Falha do provedor sem resposta: o custo fecha pela liberação, que lança.
    fetch: () => Promise.resolve(new Response('{}', { status: 500 })),
    safetyFetch: fakeClassifier(['allow']).fetch,
    imageModelId,
    imageStore: testImageStore(),
  });

  // Depois dos cabeçalhos, o erro derruba a conexão: o cliente vê a resposta abortada.
  await request(target)
    .post(`/conversations/${conversation.id}/images`)
    .set('Authorization', user.auth)
    .set('User-Agent', BROWSER_UA)
    .send({ requestId: randomUUID(), prompt: 'Um gato' })
    .catch(() => undefined);

  const index = setSpy.mock.calls.findIndex(([, ms]) => ms === 15_000);
  expect(index, 'heartbeat criado depois do start').toBeGreaterThanOrEqual(0);
  await vi.waitFor(() => {
    expect(clearSpy).toHaveBeenCalledWith(setSpy.mock.results[index]?.value);
  });
});

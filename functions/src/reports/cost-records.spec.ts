import { randomUUID } from 'node:crypto';
import { FieldValue } from 'firebase-admin/firestore';
import { testDb, testUid } from '../testing/firestore';
import { reserveSafetyBudget, settleSafetyBudget } from '../safety/budget';
import { CLASSIFIER_COSTS, IMAGE_COSTS, recordImageCost } from './cost-records';

const db = testDb();
const NOW = new Date('2038-06-01T01:00:00Z'); // 31/05 em São Paulo.

beforeEach(async () => {
  await db.recursiveDelete(db.collection(CLASSIFIER_COSTS));
  await db.recursiveDelete(db.collection(IMAGE_COSTS));
});

async function classify(costNanoUsd: number | null, planId: 'free' | 'plus' = 'plus') {
  const call = { uid: testUid(), requestId: randomUUID(), stage: 'input' as const };
  await reserveSafetyBudget(db, {
    ...call,
    planId,
    worstCaseNanoUsd: 1_000,
    globalCapNanoUsd: 1_000_000_000,
    now: NOW,
  });
  return { call, settle: () => settleSafetyBudget(db, { ...call, costNanoUsd }) };
}

const totals = async (id: string) => (await db.doc(`${CLASSIFIER_COSTS}/${id}`).get()).data();

describe('total do classificador por dia e plano (#135)', () => {
  it('soma no acerto, uma vez por chamada, sem identificar o usuário', async () => {
    const first = await classify(300);
    await first.settle();
    await first.settle();
    await (await classify(200)).settle();
    await (await classify(50, 'free')).settle();

    expect(await totals('2038-05-31_plus')).toEqual({
      day: '2038-05-31',
      month: '2038-05',
      planId: 'plus',
      costNanoUsd: 500,
      calls: 2,
      callsWithoutCost: 0,
    });
    expect(await totals('2038-05-31_free')).toMatchObject({ costNanoUsd: 50, calls: 1 });
  });

  it('chamada sem custo informado conta pelo pior caso e fica marcada', async () => {
    await (await classify(null)).settle();
    expect(await totals('2038-05-31_plus')).toMatchObject({
      costNanoUsd: 1_000,
      calls: 1,
      callsWithoutCost: 1,
    });
  });

  it('reserva anterior ao plano gravado vai para "sem plano"', async () => {
    const { call, settle } = await classify(70);
    const doc = db.doc(`safetyCalls/${call.uid}_${call.requestId}_input`);
    await doc.update({ planId: FieldValue.delete() });
    await settle();
    expect(await totals('2038-05-31_none')).toMatchObject({ planId: null, costNanoUsd: 70 });
  });
});

describe('registro por imagem (#135)', () => {
  it('guarda custo, plano, data e quem paga, sem identificar o usuário', async () => {
    await recordImageCost(db, {
      planId: 'free',
      costNanoUsd: null,
      paidBy: 'product',
      model: 'google/x',
      reconcilable: true,
      now: NOW,
    });
    const [doc] = (await db.collection(IMAGE_COSTS).get()).docs;
    const data = doc?.data() ?? {};
    expect({ ...data, createdAt: (doc?.get('createdAt') as { toDate(): Date }).toDate() }).toEqual({
      planId: 'free',
      costNanoUsd: null,
      paidBy: 'product',
      model: 'google/x',
      reconcilable: true,
      month: '2038-05',
      createdAt: NOW,
    });
  });
});

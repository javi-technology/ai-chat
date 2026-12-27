import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Timestamp } from 'firebase-admin/firestore';
import { testDb, testUid } from '../testing/firestore';
import { usageCostsBetween } from './ledger';

const db = testDb();
const START = new Date('2039-03-01T03:00:00Z');
const END = new Date('2039-04-01T03:00:00Z');

async function entry(id: string, type: string, createdAt: Date, extra: object) {
  await db
    .doc(`users/${testUid()}/ledger/${id}_${type}`)
    .set({ type, createdAt: Timestamp.fromDate(createdAt), costNanoUsd: 100, ...extra });
}

describe('custos do ledger por período (#135)', () => {
  it('devolve usage e refund de todos os usuários no intervalo, com o plano gravado', async () => {
    await entry('a', 'usage', START, { planId: 'plus', absorbedNanoUsd: 7 });
    await entry('b', 'usage', new Date(END.getTime() - 1), { planId: null });
    await entry('c', 'usage', new Date('2039-03-10T12:00:00Z'), {});
    await entry('d', 'refund', new Date('2039-03-10T12:00:00Z'), { planId: 'pro' });
    await entry('h', 'usage', new Date('2039-03-10T12:00:00Z'), { costNanoUsd: null });
    await entry('e', 'top_up', new Date('2039-03-10T12:00:00Z'), { costNanoUsd: null });
    await entry('f', 'usage', END, { planId: 'plus' });
    await entry('g', 'usage', new Date(START.getTime() - 1), { planId: 'plus' });

    const found = [];
    for await (const cost of usageCostsBetween(db, START, END)) found.push(cost);

    expect(found).toHaveLength(5);
    expect(found).toEqual(
      expect.arrayContaining([
        { type: 'usage', planId: 'plus', costNanoUsd: 100, absorbedNanoUsd: 7 },
        // `null` e ausente são "sem dado", nunca Free suposto.
        { type: 'usage', planId: null, costNanoUsd: 100, absorbedNanoUsd: 0 },
        // Sem custo não some nem vira zero: quem soma precisa saber.
        { type: 'usage', planId: null, costNanoUsd: null, absorbedNanoUsd: 0 },
        { type: 'refund', planId: 'pro', costNanoUsd: 100, absorbedNanoUsd: 0 },
      ]),
    );
  });

  // O emulador não exige índice; sem ele, a consulta falha em produção.
  it('declara o índice de grupo de coleção sem perder os da coleção', () => {
    const { fieldOverrides } = JSON.parse(
      readFileSync(resolve(__dirname, '../../../firestore.indexes.json'), 'utf8'),
    ) as { fieldOverrides: unknown[] };
    expect(fieldOverrides).toContainEqual({
      collectionGroup: 'ledger',
      fieldPath: 'createdAt',
      indexes: [
        { order: 'ASCENDING', queryScope: 'COLLECTION' },
        { order: 'DESCENDING', queryScope: 'COLLECTION' },
        { arrayConfig: 'CONTAINS', queryScope: 'COLLECTION' },
        { order: 'ASCENDING', queryScope: 'COLLECTION_GROUP' },
      ],
    });
  });
});

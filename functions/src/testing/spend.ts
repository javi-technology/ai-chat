import type { Firestore } from 'firebase-admin/firestore';
import { addSpend, spendRefs } from '../spend/counter';

/**
 * O contador global de gasto é um só no emulador, dividido por todos os
 * arquivos: cada teste do limite usa um dia próprio e o limpa antes.
 */
export async function clearSpend(db: Firestore, day: string): Promise<void> {
  const docs = await db.collection('globalSpend').where('day', '==', day).get();
  await Promise.all(docs.docs.map((doc) => doc.ref.delete()));
}

/** Leva o gasto do dia de `now` ao valor dado, em nano-USD. */
export async function seedSpend(db: Firestore, now: Date, nanoUsd: number): Promise<void> {
  await db.runTransaction((tx) => {
    addSpend(tx, db, now, nanoUsd);
    return Promise.resolve();
  });
}

/** Soma das partes do dia, em nano-USD. */
export async function spendOf(db: Firestore, day: string): Promise<number> {
  const docs = await db.getAll(...spendRefs(db, day));
  return docs.reduce((sum, doc) => sum + ((doc.get('spentNanoUsd') as number | undefined) ?? 0), 0);
}

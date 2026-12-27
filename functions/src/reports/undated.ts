import { Timestamp, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { EARLIEST_INSTANT_MS, instantOrNull, LATEST_INSTANT_MS } from './instant';

/**
 * Registros sem a data `field`, ou com ela ilegível, que nenhuma consulta por
 * período acha. Duas contagens dizem se existe algum; só então a coleção é lida
 * inteira. A consulta e o `instantOrNull` usam o mesmo intervalo e tipo.
 */
export async function undatedDocs(
  db: Firestore,
  collection: string,
  field: string,
  storedAs: 'number' | 'timestamp',
): Promise<QueryDocumentSnapshot[]> {
  const records = db.collection(collection);
  const bound = (ms: number) => (storedAs === 'number' ? ms : Timestamp.fromMillis(ms));
  // Intervalo de um tipo só: também deixa de fora a data com o tipo errado.
  const dated = records
    .where(field, '>=', bound(EARLIEST_INSTANT_MS))
    .where(field, '<=', bound(LATEST_INSTANT_MS));
  const [total, withDate] = await Promise.all([records.count().get(), dated.count().get()]);
  if (total.data().count <= withDate.data().count) return [];
  const undated: QueryDocumentSnapshot[] = [];
  for await (const doc of records.stream() as AsyncIterable<QueryDocumentSnapshot>) {
    const value: unknown = doc.get(field);
    const rightType =
      storedAs === 'number' ? typeof value === 'number' : value instanceof Timestamp;
    if (!rightType || instantOrNull(value) === null) undated.push(doc);
  }
  return undated;
}

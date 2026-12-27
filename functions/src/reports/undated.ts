import { Timestamp, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

/**
 * Registros sem a data `field`, que nenhuma consulta por período acha (o
 * Firestore não indexa campo ausente). Duas contagens dizem se existe algum; só
 * então a coleção é lida inteira.
 */
export async function undatedDocs(
  db: Firestore,
  collection: string,
  field: string,
  earliest: number | Timestamp,
): Promise<QueryDocumentSnapshot[]> {
  const records = db.collection(collection);
  // Intervalo de um tipo só: também deixa de fora a data com o tipo errado.
  const dated = records.where(field, '>=', earliest);
  const [total, withDate] = await Promise.all([records.count().get(), dated.count().get()]);
  if (total.data().count <= withDate.data().count) return [];
  const undated: QueryDocumentSnapshot[] = [];
  for await (const doc of records.stream() as AsyncIterable<QueryDocumentSnapshot>) {
    const value: unknown = doc.get(field);
    const hasDate =
      typeof earliest === 'number' ? typeof value === 'number' : value instanceof Timestamp;
    if (!hasDate) undated.push(doc);
  }
  return undated;
}

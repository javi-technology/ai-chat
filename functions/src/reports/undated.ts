import { Timestamp, type Firestore, type QueryDocumentSnapshot } from 'firebase-admin/firestore';

/** O mesmo critério do `where(field, '>=', earliest)`: tipo igual e valor no intervalo. */
function isDated(value: unknown, earliest: number | Timestamp): boolean {
  // `NaN >= n` é falso, como na consulta.
  if (typeof earliest === 'number') return typeof value === 'number' && value >= earliest;
  return value instanceof Timestamp && value.toMillis() >= earliest.toMillis();
}

/**
 * Registros sem a data `field`, ou com ela ilegível, que nenhuma consulta por período acha (o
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
    if (!isDated(doc.get(field), earliest)) undated.push(doc);
  }
  return undated;
}

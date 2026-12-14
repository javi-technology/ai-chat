import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface CompositeIndex {
  collectionGroup: string;
  queryScope: string;
  fields: { fieldPath: string; order: string }[];
}

const config = JSON.parse(
  readFileSync(resolve(__dirname, '../../../firestore.indexes.json'), 'utf8'),
) as { indexes: CompositeIndex[] };

function ascending(...fieldPaths: string[]) {
  return fieldPaths.map((fieldPath) => ({ fieldPath, order: 'ASCENDING' }));
}

// O emulador não exige índice; sem ele, a consulta da reconciliação falha
// em produção com FAILED_PRECONDITION e nenhuma reserva é acertada.
describe('índices das consultas da reconciliação', () => {
  it.each([
    ['pendentes por tentativas', ascending('status', 'attempts')],
    ['abertas vencidas por tentativas', ascending('status', 'attempts', 'expiresAt')],
  ])('declara o índice das %s', (_, fields) => {
    expect(config.indexes).toContainEqual({
      collectionGroup: 'reservations',
      queryScope: 'COLLECTION',
      fields,
    });
  });
});

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, deleteDoc, type Firestore } from 'firebase/firestore';

const COLECOES_DO_DONO = [
  'wallets/ana',
  'reservations/ana_req-1',
  'users/ana/ledger/req-1_consumo',
] as const;

let ambiente: RulesTestEnvironment;

/** O contexto devolve o Firestore no tipo compat; a API modular aceita o mesmo objeto. */
function bd(contexto: RulesTestContext): Firestore {
  return contexto.firestore() as unknown as Firestore;
}

beforeAll(async () => {
  ambiente = await initializeTestEnvironment({
    projectId: 'demo-ai-chat-regras',
    firestore: { rules: readFileSync(resolve(__dirname, '../../../firestore.rules'), 'utf8') },
  });
});

afterAll(async () => {
  await ambiente.cleanup();
});

beforeEach(async () => {
  await ambiente.clearFirestore();
  await ambiente.withSecurityRulesDisabled(async (contexto) => {
    const db = bd(contexto);
    await setDoc(doc(db, 'wallets/ana'), { uid: 'ana' });
    await setDoc(doc(db, 'reservations/ana_req-1'), { uid: 'ana' });
    await setDoc(doc(db, 'users/ana/ledger/req-1_consumo'), { uid: 'ana' });
    await setDoc(doc(db, 'conversionRates/2026-12'), { pointsPerUsd: 1 });
  });
});

describe('firestore.rules', () => {
  it.each(COLECOES_DO_DONO)('deixa o dono ler %s', async (caminho) => {
    const db = bd(ambiente.authenticatedContext('ana'));
    await assertSucceeds(getDoc(doc(db, caminho)));
  });

  it.each(COLECOES_DO_DONO)('não deixa outro usuário ler %s', async (caminho) => {
    const db = bd(ambiente.authenticatedContext('bia'));
    await assertFails(getDoc(doc(db, caminho)));
  });

  it.each(COLECOES_DO_DONO)('não deixa visitante sem login ler %s', async (caminho) => {
    const db = bd(ambiente.unauthenticatedContext());
    await assertFails(getDoc(doc(db, caminho)));
  });

  it.each([...COLECOES_DO_DONO, 'conversionRates/2026-12'])(
    'nega escrita e exclusão do cliente em %s',
    async (caminho) => {
      const db = bd(ambiente.authenticatedContext('ana'));
      await assertFails(setDoc(doc(db, caminho), { uid: 'ana', amountPoints: 1 }));
      await assertFails(deleteDoc(doc(db, caminho)));
    },
  );
});

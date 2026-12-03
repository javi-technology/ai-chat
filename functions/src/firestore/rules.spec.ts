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

const OWNER_DOCUMENTS = [
  'wallets/ana',
  'reservations/ana_req-1',
  'users/ana/ledger/req-1_usage',
] as const;

let testEnv: RulesTestEnvironment;

/** O contexto devolve o Firestore no tipo compat; a API modular aceita o mesmo objeto. */
function getDb(context: RulesTestContext): Firestore {
  return context.firestore() as unknown as Firestore;
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-ai-chat-rules',
    firestore: { rules: readFileSync(resolve(__dirname, '../../../firestore.rules'), 'utf8') },
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = getDb(context);
    await setDoc(doc(db, 'wallets/ana'), { uid: 'ana' });
    await setDoc(doc(db, 'reservations/ana_req-1'), { uid: 'ana' });
    await setDoc(doc(db, 'users/ana/ledger/req-1_usage'), { uid: 'ana' });
    await setDoc(doc(db, 'conversionRates/2026-12'), { pointsPerUsd: 1 });
  });
});

describe('firestore.rules', () => {
  it.each(OWNER_DOCUMENTS)('deixa o dono ler %s', async (docPath) => {
    const db = getDb(testEnv.authenticatedContext('ana'));
    await assertSucceeds(getDoc(doc(db, docPath)));
  });

  it.each(OWNER_DOCUMENTS)('não deixa outro usuário ler %s', async (docPath) => {
    const db = getDb(testEnv.authenticatedContext('bia'));
    await assertFails(getDoc(doc(db, docPath)));
  });

  it.each(OWNER_DOCUMENTS)('não deixa visitante sem login ler %s', async (docPath) => {
    const db = getDb(testEnv.unauthenticatedContext());
    await assertFails(getDoc(doc(db, docPath)));
  });

  it.each([...OWNER_DOCUMENTS, 'conversionRates/2026-12'])(
    'nega escrita e exclusão do cliente em %s',
    async (docPath) => {
      const db = getDb(testEnv.authenticatedContext('ana'));
      await assertFails(setDoc(doc(db, docPath), { uid: 'ana', amountPoints: 1 }));
      await assertFails(deleteDoc(doc(db, docPath)));
    },
  );
});

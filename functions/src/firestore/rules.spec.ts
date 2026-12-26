import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  orderBy,
  query,
  setDoc,
  where,
  type Firestore,
} from 'firebase/firestore';

const OWNER_DOCUMENTS = [
  'wallets/ana',
  'reservations/ana_req-1',
  'users/ana/ledger/req-1_usage',
  'conversations/c1',
  'conversations/c1/messages/m1',
  'conversations/c1/attachments/a1',
] as const;

/** Início da conta atual: o ledger de uma conta excluída antes fica oculto. */
const ACCOUNT_EPOCH = new Date('2026-12-03T12:00:00Z');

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
    await setDoc(doc(db, 'users/ana'), { accountEpoch: ACCOUNT_EPOCH });
    await setDoc(doc(db, 'users/ana/ledger/req-1_usage'), {
      uid: 'ana',
      createdAt: new Date('2026-12-03T12:00:01Z'),
    });
    await setDoc(doc(db, 'users/ana/ledger/antigo_usage'), {
      uid: 'ana',
      createdAt: new Date('2026-12-02T09:00:00Z'),
    });
    await setDoc(doc(db, 'conversionRates/2026-12'), { pointsPerUsd: 1 });
    await setDoc(doc(db, 'conversations/c1'), { uid: 'ana', updatedAt: ACCOUNT_EPOCH });
    await setDoc(doc(db, 'conversations/c1/messages/m1'), { role: 'user', position: 0 });
    await setDoc(doc(db, 'conversations/c1/attachments/a1'), {
      dataUrl: 'data:image/jpeg;base64,',
    });
    await setDoc(doc(db, 'conversations/c2'), { uid: 'bia', updatedAt: ACCOUNT_EPOCH });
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

  it.each(['monthlyParameters/2026-12', 'classifierCosts/2026-12-01_free', 'imageCosts/i1'])(
    'nega leitura e escrita do cliente em %s (#135)',
    async (docPath) => {
      const db = getDb(testEnv.authenticatedContext('ana', { javiChatRole: 'admin' }));
      await assertFails(getDoc(doc(db, docPath)));
      await assertFails(setDoc(doc(db, docPath), { costNanoUsd: 0 }));
    },
  );

  it('deixa o dono listar só as próprias conversas', async () => {
    const db = getDb(testEnv.authenticatedContext('ana'));
    const conversations = collection(db, 'conversations');
    await assertSucceeds(
      getDocs(query(conversations, where('uid', '==', 'ana'), orderBy('updatedAt', 'desc'))),
    );
    await assertFails(getDocs(conversations));
    await assertSucceeds(getDocs(query(collection(db, 'conversations/c1/messages'))));
    await assertFails(getDocs(query(collection(db, 'conversations/c2/messages'))));
  });

  it('não deixa ler o ledger de uma conta anterior, excluída antes do recadastro', async () => {
    const db = getDb(testEnv.authenticatedContext('ana'));
    await assertFails(getDoc(doc(db, 'users/ana/ledger/antigo_usage')));
  });

  it('não deixa ler o ledger sem perfil (conta excluída)', async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await deleteDoc(doc(getDb(context), 'users/ana'));
    });
    const db = getDb(testEnv.authenticatedContext('ana'));
    await assertFails(getDoc(doc(db, 'users/ana/ledger/req-1_usage')));
  });
});

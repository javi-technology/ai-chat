import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  assertFails,
  type RulesTestContext,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing';
import { getBytes, ref, uploadBytes, type FirebaseStorage } from 'firebase/storage';

const IMAGE = 'users/ana/conversations/c1/images/a1';

let testEnv: RulesTestEnvironment;

/** O contexto devolve o Storage compat, que a API modular aceita como `FirebaseStorage`. */
function storageOf(context: RulesTestContext): FirebaseStorage {
  return context.storage();
}

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: 'demo-ai-chat-rules',
    storage: { rules: readFileSync(resolve(__dirname, '../../../storage.rules'), 'utf8') },
  });
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await uploadBytes(ref(storageOf(context), IMAGE), new Uint8Array([1, 2, 3]));
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

describe('storage.rules (#126)', () => {
  it('nega ao dono ler ou gravar a imagem gerada: tudo passa pelas Functions', async () => {
    const storage = storageOf(testEnv.authenticatedContext('ana'));
    await assertFails(getBytes(ref(storage, IMAGE)));
    await assertFails(uploadBytes(ref(storage, IMAGE), new Uint8Array([4])));
  });

  it('nega a outro usuário e a quem não entrou', async () => {
    await assertFails(getBytes(ref(storageOf(testEnv.authenticatedContext('bia')), IMAGE)));
    await assertFails(getBytes(ref(storageOf(testEnv.unauthenticatedContext()), IMAGE)));
  });
});

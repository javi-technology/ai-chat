import { getStorage } from 'firebase-admin/storage';
import { bucketImageStore, type ImageStore } from '../storage/image-store';
import { testDb } from './firestore';

/**
 * Storage do emulador (`firebase emulators:exec` define
 * FIREBASE_STORAGE_EMULATOR_HOST), no bucket padrão do app de teste (#126).
 */
export function testImageStore(): ImageStore {
  if (!process.env['FIREBASE_STORAGE_EMULATOR_HOST']) {
    throw new Error('Rode os testes com `npm test -w functions` (emulador do Storage).');
  }
  // Mesmo app do Firestore de teste, que já traz o bucket.
  testDb();
  return bucketImageStore(() => getStorage().bucket());
}

// Popula o Firestore do emulador com os documentos que a operação cria em
// produção (planos, modelos, fator e termos). Só para desenvolvimento.
// Uso: com os emuladores no ar, `npm run seed:emulator -w functions`.
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { seedEmulator } from '../src/testing/seed-emulator.ts';

const app = initializeApp({ projectId: process.env['GCLOUD_PROJECT'] ?? 'javitech-8797d' });
await seedEmulator(getFirestore(app, 'aichatdb'), process.env);
console.info('Emulador populado.');

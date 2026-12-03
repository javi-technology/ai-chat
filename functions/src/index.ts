import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import { getAuth } from 'firebase-admin/auth';
import { createApp } from './app';
import { completePendingDeletions } from './account/deletion';
import { adminAuthDeps, adminOobSender } from './auth/admin';
import { reconcileReservations as reconcile } from './billing/reconciliation';
import { getDb } from './firestore/db';
import { fetchGenerationCost } from './openrouter/generation';

setGlobalOptions({ region: 'southamerica-east1' });

const openrouterApiKey = defineSecret('OPENROUTER_API_KEY');
/** Segredo do HMAC do IP nos contadores de rate limit (bloco 6). */
const ipHashSecret = defineSecret('IP_HASH_SECRET');

/** Tentativas (uma por minuto) sem custo no `/generation` antes do alerta. */
const MAX_RECONCILIATION_ATTEMPTS = 10;

/** Site `ai-chat` do Hosting; no emulador, também o `ng serve` local. */
const ALLOWED_ORIGINS = [
  'https://ai-chat.web.app',
  'https://ai-chat.firebaseapp.com',
  ...(process.env['FUNCTIONS_EMULATOR'] === 'true' ? ['http://localhost:4200'] : []),
];

export const chatApi = onRequest(
  { secrets: [ipHashSecret] },
  createApp({
    db: getDb(),
    ...adminAuthDeps(getAuth()),
    ipHashSecret: () => ipHashSecret.value(),
    sendOobEmail: adminOobSender(process.env['GCLOUD_PROJECT'] ?? ''),
    allowedOrigins: ALLOWED_ORIGINS,
  }),
);

export const reconcileReservations = onSchedule(
  { schedule: 'every 1 minutes', secrets: [openrouterApiKey] },
  async () => {
    await reconcile(getDb(), {
      now: new Date(),
      lookup: (generationId) =>
        fetchGenerationCost(generationId, { apiKey: openrouterApiKey.value() }),
      maxAttempts: MAX_RECONCILIATION_ATTEMPTS,
    });
  },
);

/** Conclui exclusões de conta que falharam depois da transação (marcador). */
export const completeAccountDeletions = onSchedule({ schedule: 'every 10 minutes' }, async () => {
  await completePendingDeletions(getDb());
});

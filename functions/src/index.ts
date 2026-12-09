import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret, projectID } from 'firebase-functions/params';
import { getAuth } from 'firebase-admin/auth';
import { createApp } from './app';
import { completePendingDeletions } from './account/deletion';
import { adminAuthDeps, adminOobSender } from './auth/admin';
import { reconcileReservations as reconcile } from './billing/reconciliation';
import { getDb } from './firestore/db';
import { fetchGenerationCost } from './openrouter/generation';
import { deploymentProtectedValues } from './safety/protected-values';

setGlobalOptions({ region: 'us-central1' });

const openrouterApiKey = defineSecret('OPENROUTER_API_KEY');
/** Segredo do HMAC do IP nos contadores de rate limit (bloco 6). */
const ipHashSecret = defineSecret('IP_HASH_SECRET');

/** Tentativas (uma por minuto) sem custo no `/generation` antes do alerta. */
const MAX_RECONCILIATION_ATTEMPTS = 10;

/** Site `ai-chat-javi` do Hosting; no emulador, também o `ng serve` local. */
const HOSTING_ORIGINS = ['https://ai-chat-javi.web.app', 'https://ai-chat-javi.firebaseapp.com'];
const ALLOWED_ORIGINS = [
  ...HOSTING_ORIGINS,
  ...(process.env['FUNCTIONS_EMULATOR'] === 'true' ? ['http://localhost:4200'] : []),
];

/**
 * Configuração do ADR 0001: 15 min de timeout (raciocínio longo), stream é
 * espera de rede (dezenas de conversas por instância).
 */
export const chatApi = onRequest(
  {
    secrets: [ipHashSecret, openrouterApiKey],
    timeoutSeconds: 900,
    concurrency: 80,
    cpu: 1,
    memory: '512MiB',
  },
  createApp({
    db: getDb(),
    ...adminAuthDeps(getAuth()),
    ipHashSecret: () => ipHashSecret.value(),
    openrouterApiKey: () => openrouterApiKey.value(),
    sendOobEmail: adminOobSender(() => projectID.value()),
    // O chat nunca reproduz nem confirma esses valores (issue #52).
    protectedValues: () =>
      deploymentProtectedValues({
        secrets: [openrouterApiKey.value(), ipHashSecret.value()],
        projectId: projectID.value(),
        origins: HOSTING_ORIGINS,
      }),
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

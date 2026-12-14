import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret, projectID } from 'firebase-functions/params';
import { getAuth } from 'firebase-admin/auth';
import { createApp } from './app';
import { completePendingDeletions } from './account/deletion';
import { adminAuthDeps, adminOobSender } from './auth/admin';
import { reconcileReservations as reconcile } from './billing/reconciliation';
import { runModelSync } from './catalog/sync';
import { getDb } from './firestore/db';
import { fetchGenerationCost } from './openrouter/generation';
import { deploymentProtectedValues } from './safety/deployment-values';

setGlobalOptions({ region: 'us-central1' });

const openrouterApiKey = defineSecret('OPENROUTER_API_KEY');
/** Segredo do HMAC do IP nos contadores de rate limit (bloco 6). */
const ipHashSecret = defineSecret('IP_HASH_SECRET');
/**
 * Chave dedicada do classificador de segurança (#57), com limite diário de
 * US$ 10 configurado na OpenRouter. Nunca a chave sem limite do spike.
 */
const safetyApiKey = defineSecret('OPENROUTER_SAFETY_API_KEY');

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
    secrets: [ipHashSecret, openrouterApiKey, safetyApiKey],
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
    safetyApiKey: () => safetyApiKey.value(),
    protectedValues: () =>
      deploymentProtectedValues({
        openrouterApiKey: openrouterApiKey.value(),
        safetyApiKey: safetyApiKey.value(),
        ipHashSecret: ipHashSecret.value(),
        projectId: projectID.value(),
        hosts: HOSTING_ORIGINS.map((origin) => new URL(origin).host),
      }),
    sendOobEmail: adminOobSender(() => projectID.value()),
    allowedOrigins: ALLOWED_ORIGINS,
  }),
);

/**
 * Uma rodada por vez: uma instância (`maxInstances`) que atende uma
 * requisição por vez (`concurrency`; o padrão da 2ª geração é 80). Rodadas
 * sobrepostas repetiriam a consulta e a tentativa da mesma reserva
 * (`countAttempt`); o disparo que chega com a anterior ainda rodando é
 * recusado e a próxima rodada, um minuto depois, segue a fila.
 */
export const reconcileReservations = onSchedule(
  {
    schedule: 'every 1 minutes',
    secrets: [openrouterApiKey],
    maxInstances: 1,
    concurrency: 1,
  },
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

/**
 * Sincronização diária do catálogo com o `GET /api/v1/models` da OpenRouter
 * (bloco 3, #86), às 03:00 de Brasília. O endpoint é público: sem segredo.
 * Uma rodada por vez; falha não grava nada e lança, e o agendador tenta de
 * novo até 3 vezes, com pelo menos 10 minutos entre as tentativas.
 */
export const sincronizarModelos = onSchedule(
  {
    schedule: '0 3 * * *',
    timeZone: 'America/Sao_Paulo',
    maxInstances: 1,
    concurrency: 1,
    retryCount: 3,
    minBackoffSeconds: 600,
  },
  async () => {
    await runModelSync(getDb());
  },
);

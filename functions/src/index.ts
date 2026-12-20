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
import { cancelSubscriptionOnDeletion, reviewDueAccounts } from './payments/accounts';
import { isBillingEnabled } from './payments/flag';
import { lazyStripeGateway } from './payments/gateway';
import { createWebhookApp, stripeEventVerifier } from './payments/webhook-app';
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
/**
 * Cobrança (#10): chave secreta da Stripe e segredo de assinatura do endpoint
 * do webhook. Precisam existir no Secret Manager antes do deploy, mesmo com
 * a cobrança desligada (`BILLING_ENABLED`, variável de ambiente das Functions).
 */
const stripeSecretKey = defineSecret('STRIPE_SECRET_KEY');
const stripeWebhookSecret = defineSecret('STRIPE_WEBHOOK_SECRET');
const stripe = lazyStripeGateway(() => stripeSecretKey.value());
const billingEnabled = () => isBillingEnabled(process.env);

/**
 * Tentativas sem custo no `/generation` antes do alerta. Com uma rodada por
 * dia (#87), 10 tentativas cobrem até 10 dias.
 */
const MAX_RECONCILIATION_ATTEMPTS = 10;

/**
 * Fuso das rodadas agendadas (#87): madrugada de Brasília, fora do horário de
 * uso e sem coincidir com a `sincronizarModelos` (03:00, #86).
 */
const SCHEDULE_TIME_ZONE = 'America/Sao_Paulo';

/**
 * Transição da #96: origens do site antigo `ai-chat-javi`, ainda no ar. Saem
 * quando ele for desativado; basta esvaziar esta lista.
 */
const LEGACY_HOSTING_ORIGINS = [
  'https://ai-chat-javi.web.app',
  'https://ai-chat-javi.firebaseapp.com',
];

/** Site `javi-chat` do Hosting, mais o antigo durante a transição. */
const HOSTING_ORIGINS = [
  'https://javi-chat.web.app',
  'https://javi-chat.firebaseapp.com',
  ...LEGACY_HOSTING_ORIGINS,
];

/** Site para onde o checkout e o portal da Stripe voltam. */
const APP_BASE_URL = HOSTING_ORIGINS[0] ?? 'https://javi-chat.web.app';

/** No emulador, também o `ng serve` local. */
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
    secrets: [ipHashSecret, openrouterApiKey, safetyApiKey, stripeSecretKey],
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
        stripeSecretKey: stripeSecretKey.value(),
        projectId: projectID.value(),
        hosts: HOSTING_ORIGINS.map((origin) => new URL(origin).host),
      }),
    sendOobEmail: adminOobSender(() => projectID.value()),
    allowedOrigins: ALLOWED_ORIGINS,
    billing: { gateway: stripe, enabled: billingEnabled, appBaseUrl: APP_BASE_URL },
  }),
);

/**
 * Webhook da Stripe (#10): URL cadastrada no painel da Stripe. Só a Stripe
 * chama, sem CORS; a assinatura do evento é conferida com o segredo do
 * endpoint.
 */
export const stripeWebhook = onRequest(
  { secrets: [stripeSecretKey, stripeWebhookSecret], concurrency: 80, memory: '256MiB' },
  createWebhookApp({
    db: getDb(),
    gateway: stripe,
    now: () => new Date(),
    verifyEvent: stripeEventVerifier(() => stripeWebhookSecret.value()),
    billingEnabled,
  }),
);

/**
 * De hora em hora (#10): rebaixa ao fim da carência de 7 dias, do período
 * cancelado ou da concessão manual, mesmo sem evento da Stripe. Uma rodada
 * por vez; o que falhar fica para a próxima hora.
 */
export const revisarAssinaturas = onSchedule(
  {
    schedule: '15 * * * *',
    timeZone: SCHEDULE_TIME_ZONE,
    secrets: [stripeSecretKey],
    maxInstances: 1,
    concurrency: 1,
  },
  async () => {
    await reviewDueAccounts({ db: getDb(), gateway: stripe }, new Date());
  },
);

/**
 * Uma rodada por dia, às 04:00 de Brasília (#87). Uma rodada por vez: uma
 * instância (`maxInstances`) que atende uma requisição por vez (`concurrency`;
 * o padrão da 2ª geração é 80). Rodadas sobrepostas repetiriam a consulta e a
 * tentativa da mesma reserva (`countAttempt`); o disparo que chega com a
 * anterior ainda rodando é recusado e a próxima rodada, no dia seguinte, segue
 * a fila.
 */
export const reconcileReservations = onSchedule(
  {
    schedule: '0 4 * * *',
    timeZone: SCHEDULE_TIME_ZONE,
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

/**
 * Conclui exclusões de conta que falharam depois da transação (marcador). Uma
 * rodada por semana, domingo às 04:30 de Brasília (#87); repetir a exclusão
 * conclui antes.
 */
export const completeAccountDeletions = onSchedule(
  { schedule: '30 4 * * 0', timeZone: SCHEDULE_TIME_ZONE, secrets: [stripeSecretKey] },
  async () => {
    const db = getDb();
    await completePendingDeletions(db, {
      cancelSubscription: (uid) =>
        cancelSubscriptionOnDeletion({ db, gateway: stripe }, uid, new Date()),
    });
  },
);

/**
 * Sincronização diária do catálogo com o `GET /api/v1/models` da OpenRouter
 * (bloco 3, #86), às 03:00 de Brasília. O endpoint é público: sem segredo.
 * Uma rodada por vez; falha não grava nada e lança, e o agendador tenta de
 * novo até 3 vezes, com pelo menos 10 minutos entre as tentativas.
 */
export const sincronizarModelos = onSchedule(
  {
    schedule: '0 3 * * *',
    timeZone: SCHEDULE_TIME_ZONE,
    maxInstances: 1,
    concurrency: 1,
    retryCount: 3,
    minBackoffSeconds: 600,
  },
  async () => {
    await runModelSync(getDb());
  },
);

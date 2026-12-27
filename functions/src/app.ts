import express, { type Express } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import type { HealthResponse } from '@ai-chat/shared';
import { accountRoutes } from './account/routes';
import type { VerifyIdToken } from './auth/authenticate';
import { authEmailRoutes } from './auth/email-routes';
import type { SendOobEmail } from './auth/oob-email';
import { chatRoutes } from './chat/routes';
import { corsFor } from './cors';
import { errorHandler } from './errors';
import { adminRoutes } from './payments/admin-routes';
import type { StripeGateway } from './payments/gateway';
import { cancelSubscriptionOnDeletion, reviewAccount } from './payments/accounts';
import { billingRoutes } from './payments/routes';
import { reportRoutes } from './reports/routes';
import { stripeWebhookRoutes, type VerifyStripeEvent } from './payments/webhook-app';
import { getStorage } from 'firebase-admin/storage';
import { bucketImageStore, type ImageStore } from './storage/image-store';

/** Dependências externas do app, injetadas para os testes. */
export interface AppDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  /** Segredo do HMAC do IP nos contadores de rate limit (`IP_HASH_SECRET`). */
  ipHashSecret: () => string;
  /** Pede ao Firebase os e-mails de nova senha e de verificação. */
  sendOobEmail: SendOobEmail;
  /** Chave da OpenRouter (`OPENROUTER_API_KEY`), lida só na hora da chamada. */
  openrouterApiKey: () => string;
  /** `fetch` da OpenRouter; os testes passam uma OpenRouter simulada. */
  openrouterFetch?: typeof fetch;
  /** Chave dedicada do classificador (`OPENROUTER_SAFETY_API_KEY`), com limite no provedor. */
  safetyApiKey: () => string;
  /** `fetch` do classificador; os testes passam um classificador simulado. */
  safetyFetch?: typeof fetch;
  /** Valores operacionais reais para o comparador local; nunca saem do servidor. */
  protectedValues?: () => readonly string[];
  now?: () => Date;
  /**
   * Imagens geradas no chat (#126). Ausente, o bucket padrão do projeto no
   * Firebase Storage (Admin SDK); os testes passam o emulador.
   */
  imageStore?: ImageStore;
  /** `models/{id}` do modelo de imagem (#126); padrão `IMAGE_MODEL_ID`. */
  imageModelId?: string;
  /** Prazo da geração de imagem na OpenRouter (#126); padrão `IMAGE_TIMEOUT_MS`. */
  imageTimeoutMs?: number;
  /** Origens liberadas no CORS (site `javi-chat` do Hosting). */
  allowedOrigins?: readonly string[];
  /**
   * Cobrança pela Stripe (#10). Ausente, fica desligada e nada chega à Stripe;
   * a concessão manual funciona sempre.
   */
  billing?: {
    gateway: StripeGateway;
    /** `BILLING_ENABLED`. */
    enabled: () => boolean;
    /** Origem do site, para os retornos do checkout e do portal. */
    appBaseUrl: string;
    /**
     * Confere a assinatura do evento do webhook (`STRIPE_WEBHOOK_SECRET`).
     * Ausente, nenhum evento é aceito.
     */
    verifyEvent?: VerifyStripeEvent;
  };
}

/** Sem cobrança configurada, toda chamada à Stripe falha fechado. */
function disabledGateway(): StripeGateway {
  const fail = () => Promise.reject(new Error('Cobrança não configurada.'));
  return {
    retrieveSubscription: fail,
    createCustomer: fail,
    createCheckoutSession: fail,
    scheduleChangeAtRenewal: fail,
    clearScheduledChange: fail,
    setCancelAtPeriodEnd: fail,
    cancelSubscriptionNow: fail,
    createPortalSession: fail,
    invoicePaymentIntent: fail,
    refundPayment: fail,
    paymentIntentOwner: fail,
  };
}

/** Sem cobrança configurada, nenhum evento do webhook é aceito. */
const rejectEvent: VerifyStripeEvent = () => {
  throw new Error('Cobrança não configurada.');
};

/** App Express servido pela função `api`. */
export function createApp({
  db,
  verifyIdToken,
  ipHashSecret,
  sendOobEmail,
  openrouterApiKey,
  openrouterFetch,
  safetyApiKey,
  safetyFetch,
  protectedValues = () => [],
  now = () => new Date(),
  allowedOrigins = [],
  imageStore = bucketImageStore(() => getStorage().bucket()),
  imageModelId,
  imageTimeoutMs,
  billing = {
    gateway: disabledGateway(),
    enabled: () => false,
    appBaseUrl: '',
  },
}: AppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  // Webhook da Stripe (#111): antes do CORS (só a Stripe chama) e do
  // `express.json()` (a assinatura confere o corpo cru).
  app.use(
    stripeWebhookRoutes({
      db,
      gateway: billing.gateway,
      now,
      verifyEvent: billing.verifyEvent ?? rejectEvent,
      billingEnabled: billing.enabled,
    }),
  );
  app.use(corsFor(allowedOrigins));
  // Revisão sob demanda da conta (#111), no lugar da antiga função agendada.
  const review = (uid: string) => reviewAccount({ db, gateway: billing.gateway }, uid, now);
  // Folga para `MAX_MESSAGE_CHARS` em UTF-8; acima disso, 413 MESSAGE_TOO_LONG.
  // No envio de mensagem, 2 MB: cabe também a imagem de até 700 KB em base64 (#83).
  // O parser geral pula o corpo já lido pelo da rota.
  app.post(['/messages', '/conversations/:id/messages'], express.json({ limit: '2mb' }));
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => {
    const body: HealthResponse = { status: 'ok' };
    res.json(body);
  });

  app.use(
    accountRoutes({
      db,
      verifyIdToken,
      ipHashSecret,
      now,
      cancelSubscription: (uid) =>
        cancelSubscriptionOnDeletion({ db, gateway: billing.gateway }, uid, now()),
      reviewAccount: review,
      images: imageStore,
    }),
  );
  app.use(authEmailRoutes({ db, verifyIdToken, ipHashSecret, now, sendOobEmail }));
  app.use(
    chatRoutes({
      db,
      verifyIdToken,
      now,
      ipHashSecret,
      openrouterApiKey,
      ...(openrouterFetch ? { openrouterFetch } : {}),
      safetyApiKey,
      ...(safetyFetch ? { safetyFetch } : {}),
      protectedValues,
      billingEnabled: billing.enabled,
      reviewAccount: review,
      images: imageStore,
      ...(imageModelId ? { imageModelId } : {}),
      ...(imageTimeoutMs === undefined ? {} : { imageTimeoutMs }),
    }),
  );

  app.use(
    billingRoutes({
      db,
      verifyIdToken,
      now,
      gateway: billing.gateway,
      billingEnabled: billing.enabled,
      appBaseUrl: billing.appBaseUrl,
      reviewAccount: review,
    }),
  );
  app.use(adminRoutes({ db, verifyIdToken, now, gateway: billing.gateway }));
  app.use(reportRoutes({ db, verifyIdToken, now }));

  app.use((_req, res) => {
    res.status(404).json({ code: 'ROUTE_NOT_FOUND', message: 'Rota não encontrada.' });
  });
  app.use(errorHandler);

  return app;
}

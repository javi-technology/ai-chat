import express, { type Express } from 'express';
import { logger } from 'firebase-functions';
import Stripe from 'stripe';
import { billingDisabledError, errorHandler, invalidSignatureError } from '../errors';
import { processStripeEvent, type WebhookDeps } from './webhook';

/** Confere a assinatura do evento e o devolve; lança se for inválida. */
export type VerifyStripeEvent = (rawBody: Buffer, signature: string) => Stripe.Event;

export interface WebhookAppDeps extends WebhookDeps {
  verifyEvent: VerifyStripeEvent;
  billingEnabled: () => boolean;
}

/**
 * Verificação local pela assinatura HMAC (`Stripe-Signature`) com o segredo
 * do endpoint (`STRIPE_WEBHOOK_SECRET`); não chama a API da Stripe.
 */
export function stripeEventVerifier(secret: () => string): VerifyStripeEvent {
  return (rawBody, signature) => Stripe.webhooks.constructEvent(rawBody, signature, secret());
}

/**
 * App da função `stripeWebhook` (#10). A Stripe exige o corpo cru para a
 * assinatura: nas Functions ele vem em `req.rawBody`; fora delas, o
 * `express.raw` o lê. Erro no processamento responde 5xx e a Stripe entrega
 * o evento de novo; nada do payload vai para o log.
 */
export function createWebhookApp(deps: WebhookAppDeps): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.raw({ type: '*/*', limit: '1mb' }));

  app.post('/', async (req, res) => {
    if (!deps.billingEnabled()) throw billingDisabledError();
    const signature = req.get('Stripe-Signature');
    const fromFunctions = (req as { rawBody?: unknown }).rawBody;
    const rawBody = Buffer.isBuffer(fromFunctions)
      ? fromFunctions
      : Buffer.isBuffer(req.body)
        ? req.body
        : null;
    let event: Stripe.Event;
    try {
      if (!signature || !rawBody) throw new Error('sem assinatura');
      event = deps.verifyEvent(rawBody, signature);
    } catch {
      logger.warn('billing.webhook_invalid_signature');
      throw invalidSignatureError();
    }
    const outcome = await processStripeEvent(deps, event);
    res.json({ received: true, outcome });
  });

  app.use(errorHandler);
  return app;
}

import express, { Router } from 'express';
import { logger } from 'firebase-functions';
import Stripe from 'stripe';
import { billingDisabledError, invalidSignatureError } from '../errors';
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

/** Rota do webhook da Stripe dentro da função `api` (#111). */
export const STRIPE_WEBHOOK_PATH = '/webhooks/stripe';

/**
 * Webhook da Stripe (#10), servido pela função `api` desde a #111. Montado
 * antes do CORS e do `express.json()` do app: só a Stripe chama, e a
 * assinatura exige o corpo cru. Nas Functions ele vem em `req.rawBody`; fora
 * delas, o `express.raw` o lê. Erro no processamento responde 5xx e a Stripe
 * entrega o evento de novo; nada do payload vai para o log.
 */
export function stripeWebhookRoutes(deps: WebhookAppDeps): Router {
  const router = Router();
  router.post(STRIPE_WEBHOOK_PATH, express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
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
  return router;
}

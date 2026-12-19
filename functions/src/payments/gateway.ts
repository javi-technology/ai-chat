import Stripe from 'stripe';
import type { BillingInterval } from './entitlement';

/**
 * O que o app usa da Stripe (#10). Injetado: os testes passam uma Stripe
 * falsa e nunca chamam a API real.
 */
export interface StripeGateway {
  retrieveSubscription(subscriptionId: string): Promise<Stripe.Subscription>;
  createCustomer(uid: string, idempotencyKey: string): Promise<{ id: string }>;
  createCheckoutSession(
    params: Stripe.Checkout.SessionCreateParams,
    idempotencyKey: string,
  ): Promise<{ id: string; url: string | null }>;
  /** Troca de plano que só vale na renovação (bloco 5), sem proporcional. */
  scheduleChangeAtRenewal(
    subscriptionId: string,
    next: { priceId: string; interval: BillingInterval },
  ): Promise<void>;
  /** Desfaz a troca agendada. */
  clearScheduledChange(subscriptionId: string): Promise<void>;
  /** Cancelamento que só vale na renovação; `false` desfaz o pedido. */
  setCancelAtPeriodEnd(subscriptionId: string, cancel: boolean): Promise<void>;
  /** Cancela na hora; não faz nada se a assinatura já estiver encerrada. */
  cancelSubscriptionNow(subscriptionId: string): Promise<void>;
  /** Portal da Stripe, configurado só para trocar o cartão. */
  createPortalSession(customerId: string, returnUrl: string): Promise<{ url: string }>;
  /** Pagamento (`PaymentIntent`) que quitou a fatura; `null` sem pagamento. */
  invoicePaymentIntent(invoiceId: string): Promise<string | null>;
  /** Reembolso integral do pagamento (CDC, pelo suporte). */
  refundPayment(paymentIntentId: string, idempotencyKey: string): Promise<void>;
  /** Cliente e `metadata.uid` do pagamento: diz se ele é do app. */
  paymentIntentOwner(
    paymentIntentId: string,
  ): Promise<{ customerId: string | null; uid: string | null }>;
}

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : value.id;
}

/** Adaptador do SDK da Stripe. */
export function stripeGateway(stripe: Stripe): StripeGateway {
  async function scheduleOf(subscriptionId: string): Promise<string | null> {
    return idOf((await stripe.subscriptions.retrieve(subscriptionId)).schedule);
  }

  return {
    retrieveSubscription: (subscriptionId) => stripe.subscriptions.retrieve(subscriptionId),

    async createCustomer(uid, idempotencyKey) {
      const customer = await stripe.customers.create({ metadata: { uid } }, { idempotencyKey });
      return { id: customer.id };
    },

    async createCheckoutSession(params, idempotencyKey) {
      const session = await stripe.checkout.sessions.create(params, { idempotencyKey });
      return { id: session.id, url: session.url };
    },

    async scheduleChangeAtRenewal(subscriptionId, next) {
      const existing = await scheduleOf(subscriptionId);
      const schedule = existing
        ? await stripe.subscriptionSchedules.retrieve(existing)
        : await stripe.subscriptionSchedules.create({ from_subscription: subscriptionId });
      // Depois de uma troca já vigente o schedule continua anexado e a fase
      // ativa não é mais a primeira: parte sempre da fase atual.
      const active = schedule.current_phase;
      const current = schedule.phases.find((phase) => phase.start_date === active?.start_date);
      const currentPrice = idOf(current?.items[0]?.price);
      if (!current || currentPrice === null) {
        throw new Error('Schedule da assinatura sem fase vigente.');
      }
      await stripe.subscriptionSchedules.update(schedule.id, {
        end_behavior: 'release',
        proration_behavior: 'none',
        phases: [
          {
            items: [{ price: currentPrice, quantity: 1 }],
            start_date: current.start_date,
            end_date: current.end_date,
          },
          {
            items: [{ price: next.priceId, quantity: 1 }],
            duration: { interval: next.interval, interval_count: 1 },
          },
        ],
      });
    },

    async clearScheduledChange(subscriptionId) {
      const schedule = await scheduleOf(subscriptionId);
      if (schedule) await stripe.subscriptionSchedules.release(schedule);
    },

    async setCancelAtPeriodEnd(subscriptionId, cancel) {
      const schedule = await scheduleOf(subscriptionId);
      if (schedule) await stripe.subscriptionSchedules.release(schedule);
      await stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: cancel });
    },

    async cancelSubscriptionNow(subscriptionId) {
      // Idempotente: a Stripe recusa cancelar de novo a assinatura encerrada.
      const { status } = await stripe.subscriptions.retrieve(subscriptionId);
      if (status === 'canceled' || status === 'incomplete_expired') return;
      await stripe.subscriptions.cancel(subscriptionId);
    },

    async createPortalSession(customerId, returnUrl) {
      const session = await stripe.billingPortal.sessions.create({
        customer: customerId,
        return_url: returnUrl,
      });
      return { url: session.url };
    },

    async invoicePaymentIntent(invoiceId) {
      const payments = await stripe.invoicePayments.list({ invoice: invoiceId, status: 'paid' });
      for (const { payment } of payments.data) {
        const id = idOf(payment.payment_intent);
        if (payment.type === 'payment_intent' && id !== null) return id;
      }
      return null;
    },

    async paymentIntentOwner(paymentIntentId) {
      const intent = await stripe.paymentIntents.retrieve(paymentIntentId);
      const uid = intent.metadata['uid'];
      return {
        customerId: idOf(intent.customer),
        uid: typeof uid === 'string' && uid !== '' ? uid : null,
      };
    },

    async refundPayment(paymentIntentId, idempotencyKey) {
      await stripe.refunds.create(
        { payment_intent: paymentIntentId, reason: 'requested_by_customer' },
        { idempotencyKey },
      );
    },
  };
}

/**
 * Gateway da produção: cria o cliente da Stripe no primeiro uso, com a chave
 * do Secret Manager (`STRIPE_SECRET_KEY`). Sem chave, falha antes de qualquer
 * chamada.
 */
export function lazyStripeGateway(secretKey: () => string): StripeGateway {
  let gateway: StripeGateway | null = null;
  const current = (): StripeGateway => {
    if (gateway) return gateway;
    const key = secretKey();
    if (key === '') throw new Error('STRIPE_SECRET_KEY não configurada.');
    gateway = stripeGateway(new Stripe(key));
    return gateway;
  };
  return {
    retrieveSubscription: async (...args) => current().retrieveSubscription(...args),
    createCustomer: async (...args) => current().createCustomer(...args),
    createCheckoutSession: async (...args) => current().createCheckoutSession(...args),
    scheduleChangeAtRenewal: async (...args) => current().scheduleChangeAtRenewal(...args),
    clearScheduledChange: async (...args) => current().clearScheduledChange(...args),
    setCancelAtPeriodEnd: async (...args) => current().setCancelAtPeriodEnd(...args),
    cancelSubscriptionNow: async (...args) => current().cancelSubscriptionNow(...args),
    createPortalSession: async (...args) => current().createPortalSession(...args),
    invoicePaymentIntent: async (...args) => current().invoicePaymentIntent(...args),
    refundPayment: async (...args) => current().refundPayment(...args),
    paymentIntentOwner: async (...args) => current().paymentIntentOwner(...args),
  };
}

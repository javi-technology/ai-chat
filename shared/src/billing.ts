import { z } from 'zod';

/** Planos que se assinam (#10); o Free não tem checkout. */
export const paidPlanIdSchema = z.enum(['plus', 'pro']);
export type PaidPlanId = z.infer<typeof paidPlanIdSchema>;

/** Mensal ou anual (12 meses pelo preço de 11). */
export const billingIntervalSchema = z.enum(['month', 'year']);
export type BillingInterval = z.infer<typeof billingIntervalSchema>;

/**
 * `POST /billing/checkout` (#10): abre o checkout da Stripe. O cliente gera um
 * `requestId` novo a cada intenção de compra; repetir o mesmo devolve a mesma
 * sessão (chave de idempotência na Stripe). Assinatura só com cartão; recarga
 * avulsa com cartão ou Pix, em valor livre (centavos de real).
 */
export const checkoutRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('subscription'),
    planId: paidPlanIdSchema,
    interval: billingIntervalSchema,
    requestId: z.uuid(),
  }),
  z.object({
    kind: z.literal('top_up'),
    amountBrlCents: z.number().int().positive(),
    requestId: z.uuid(),
  }),
]);
export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;

export const checkoutResponseSchema = z.object({ url: z.url() });
export type CheckoutResponse = z.infer<typeof checkoutResponseSchema>;

/** `POST /billing/subscription/change`: troca agendada para a renovação. */
export const changePlanRequestSchema = z.object({
  planId: paidPlanIdSchema,
  interval: billingIntervalSchema,
});
export type ChangePlanRequest = z.infer<typeof changePlanRequestSchema>;

/** Plano à venda, com os preços de exibição. */
export const billingPlanSchema = z.object({
  planId: paidPlanIdSchema,
  label: z.string().min(1),
  priceBrlCents: z.number().int().nonnegative(),
  annualPriceBrlCents: z.number().int().nonnegative(),
  allowancePoints: z.number().int().positive(),
});
export type BillingPlan = z.infer<typeof billingPlanSchema>;

/** Assinatura Stripe vista pelo usuário. */
export const subscriptionViewSchema = z.object({
  planId: paidPlanIdSchema.nullable(),
  interval: billingIntervalSchema.nullable(),
  status: z.enum([
    'active',
    'trialing',
    'past_due',
    'unpaid',
    'canceled',
    'incomplete',
    'incomplete_expired',
    'paused',
  ]),
  /** Cancelamento pedido: o acesso fica até `currentPeriodEnd`. */
  cancelAtPeriodEnd: z.boolean(),
  currentPeriodEnd: z.iso.datetime().nullable(),
  /** Fim da carência da falha de pagamento (7 dias), quando há falha. */
  graceEndsAt: z.iso.datetime().nullable(),
  scheduledChange: z
    .object({ planId: paidPlanIdSchema, interval: billingIntervalSchema })
    .nullable(),
});
export type SubscriptionView = z.infer<typeof subscriptionViewSchema>;

/** `GET /billing`: planos à venda, plano efetivo e assinatura. */
export const billingStatusSchema = z.object({
  /** `BILLING_ENABLED`: desligada, a web esconde a compra. */
  enabled: z.boolean(),
  planId: z.enum(['free', 'plus', 'pro']),
  planSource: z.enum(['stripe', 'manual', 'free']),
  plans: z.array(billingPlanSchema),
  subscription: subscriptionViewSchema.nullable(),
});
export type BillingStatus = z.infer<typeof billingStatusSchema>;

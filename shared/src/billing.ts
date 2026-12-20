import { z } from 'zod';

/** Planos que se assinam (#10); o Free não tem checkout. */
export const paidPlanIdSchema = z.enum(['plus', 'pro']);
export type PaidPlanId = z.infer<typeof paidPlanIdSchema>;

/** Mensal ou anual (12 meses pelo preço de 11). */
export const billingIntervalSchema = z.enum(['month', 'year']);
export type BillingInterval = z.infer<typeof billingIntervalSchema>;

/** Faixa da recarga com valor livre (#10), em centavos, limites incluídos: R$ 10,00 a R$ 500,00. */
export const TOP_UP_MIN_BRL_CENTS = 1_000;
export const TOP_UP_MAX_BRL_CENTS = 50_000;

/**
 * `POST /billing/checkout` (#10): abre o checkout da Stripe. O cliente gera um
 * `requestId` novo a cada intenção de compra; repetir o mesmo devolve a mesma
 * sessão (chave de idempotência na Stripe). Assinatura só com cartão; recarga
 * avulsa com cartão ou Pix, em valor livre (centavos de real); a faixa
 * (`TOP_UP_MIN_BRL_CENTS` a `TOP_UP_MAX_BRL_CENTS`) é conferida na API, que
 * responde `400 TOP_UP_AMOUNT_OUT_OF_RANGE` fora dela.
 */
/**
 * Origem de quem abriu o checkout (#113), devolvida no retorno da Stripe como
 * `?de=` para o Voltar de /planos. Só valores da lista; o resto é ignorado
 * (nunca vira URL), sem recusar o pagamento.
 */
export const CHECKOUT_ORIGINS = ['chat'] as const;
const checkoutOriginSchema = z.enum(CHECKOUT_ORIGINS).optional().catch(undefined);

export const checkoutRequestSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('subscription'),
    planId: paidPlanIdSchema,
    interval: billingIntervalSchema,
    requestId: z.uuid(),
    origin: checkoutOriginSchema,
  }),
  z.object({
    kind: z.literal('top_up'),
    amountBrlCents: z.number().int().positive(),
    requestId: z.uuid(),
    origin: checkoutOriginSchema,
  }),
]);
export type CheckoutRequest = z.infer<typeof checkoutRequestSchema>;

export const checkoutResponseSchema = z.object({ url: z.url() });
export type CheckoutResponse = z.infer<typeof checkoutResponseSchema>;

/**
 * `POST /billing/portal` (#113): a mesma origem fechada do checkout, devolvida
 * como `?de=` no retorno do portal da Stripe.
 */
export const portalRequestSchema = z.object({ origin: checkoutOriginSchema });
export type PortalRequest = z.infer<typeof portalRequestSchema>;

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

/** Motivo da concessão manual: obrigatório, vai só para a auditoria. */
const grantReasonSchema = z.string().trim().min(1).max(500);

/**
 * `POST /admin/grants/plan` (#10, suporte e admin): dá um plano pago até
 * `endsAt` (`null`: sem fim) ou, com `planId: null`, revoga a concessão.
 * A concessão vigente tem precedência sobre a assinatura da Stripe.
 */
export const adminPlanGrantRequestSchema = z.object({
  uid: z.string().min(1).max(128),
  planId: paidPlanIdSchema.nullable(),
  endsAt: z.iso.datetime().nullable(),
  reason: grantReasonSchema,
  requestId: z.uuid(),
});
export type AdminPlanGrantRequest = z.infer<typeof adminPlanGrantRequestSchema>;

/** Teto por concessão manual de créditos, contra erro de digitação. */
export const MAX_MANUAL_CREDIT_POINTS = 100_000;

/** `POST /admin/grants/credits` (#10): créditos como recarga (sem validade). */
export const adminCreditGrantRequestSchema = z.object({
  uid: z.string().min(1).max(128),
  points: z.number().int().positive().max(MAX_MANUAL_CREDIT_POINTS),
  reason: grantReasonSchema,
  requestId: z.uuid(),
});
export type AdminCreditGrantRequest = z.infer<typeof adminCreditGrantRequestSchema>;

/**
 * `POST /admin/refunds` (#10, suporte e admin): reembolso integral pelo CDC
 * (art. 49), sem rota self-service. Só a primeira cobrança da assinatura e
 * cada recarga, em até 7 dias corridos do pagamento.
 */
export const adminRefundRequestSchema = z.object({
  uid: z.string().min(1).max(128),
  paymentIntentId: z.string().regex(/^pi_[A-Za-z0-9_]+$/),
  reason: grantReasonSchema,
  requestId: z.uuid(),
});
export type AdminRefundRequest = z.infer<typeof adminRefundRequestSchema>;

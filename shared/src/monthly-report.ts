import { z } from 'zod';

/** Mês do relatório (`AAAA-MM`), no calendário de America/Sao_Paulo. */
export const reportMonthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);

/** Percentual em pontos-base: 10.000 = 100%. */
const bpsSchema = z.number().int().min(0).max(10_000);

/**
 * Câmbio e taxas da margem, lançados à mão por mês (#135), em
 * `monthlyParameters/{AAAA-MM}`. `null` é "sem dado": o que depende do campo
 * também fica `null` no relatório, nunca zero. Zero digitado vale zero.
 */
export const monthlyParametersSchema = z.strictObject({
  /**
   * Reais por dólar, em décimos de milésimo: R$ 5,40 = 54.000. O mínimo
   * (R$ 1,00) recusa valor digitado sem a escala.
   */
  brlPerUsdE4: z.number().int().min(10_000).max(1_000_000).nullable(),
  /** Taxa da OpenRouter na compra de créditos, somada ao custo: 5,5% = 550. */
  openrouterFeeBps: bpsSchema.nullable(),
  /** Taxa efetiva da Stripe no mês sobre a receita, já com o valor fixo por cobrança. */
  paymentFeeBps: bpsSchema.nullable(),
  /** Impostos sobre a receita. */
  taxBps: bpsSchema.nullable(),
});
export type MonthlyParameters = z.infer<typeof monthlyParametersSchema>;

/** `GET` e `PUT /admin/reports/monthly/:month/parameters`: o `PUT` envia os quatro campos. */
export const monthlyParametersResponseSchema = z.object({
  month: reportMonthSchema,
  parameters: monthlyParametersSchema,
});
export type MonthlyParametersResponse = z.infer<typeof monthlyParametersResponseSchema>;

/** Mês sem nada lançado. */
export const EMPTY_MONTHLY_PARAMETERS: MonthlyParameters = {
  brlPerUsdE4: null,
  openrouterFeeBps: null,
  paymentFeeBps: null,
  taxBps: null,
};

/**
 * Linhas do relatório: os planos; `no_plan`, custo de lançamento antigo sem
 * plano gravado (nunca estimado); e `top_ups`, receita das recargas avulsas,
 * que não têm plano. O consumo pago com recarga fica no plano do usuário.
 */
export const REPORT_BUCKETS = ['free', 'plus', 'pro', 'no_plan', 'top_ups'] as const;
export const reportBucketSchema = z.enum(REPORT_BUCKETS);
export type ReportBucket = z.infer<typeof reportBucketSchema>;

const amount = z.number().int();
const amountOrNoData = amount.nullable();

/** Valores de uma linha; `null` é "sem dado". */
export const reportAmountsSchema = z.object({
  /**
   * Receita reconhecida no mês, já com reembolsos e contestações (pode ser
   * negativa); `null` se algum pagamento da linha não tem valor.
   */
  revenueBrlCents: amountOrNoData,
  revenueNanoUsd: amountOrNoData,
  /** Custo real das gerações cobradas pela carteira (lançamentos `usage`). */
  usageNanoUsd: amountOrNoData,
  /** Parte do `usageNanoUsd` absorvida pelo produto; não soma de novo. */
  absorbedNanoUsd: amount,
  /** Parte do `usageNanoUsd` estornada ao usuário; segue sendo custo. */
  refundedNanoUsd: amountOrNoData,
  classifierNanoUsd: amountOrNoData,
  /** Imagens grátis do dia, fora da carteira; as pagas já estão no `usageNanoUsd`. */
  freeImageNanoUsd: amountOrNoData,
  /** `usage` + classificador + imagem grátis, sem a taxa da OpenRouter. */
  totalCostNanoUsd: amountOrNoData,
  /** Custo total em reais, com a taxa da OpenRouter. */
  totalCostBrlCents: amountOrNoData,
  paymentFeeBrlCents: amountOrNoData,
  taxBrlCents: amountOrNoData,
  marginBrlCents: amountOrNoData,
  /** Margem sobre a receita, em pontos-base; `null` também sem receita positiva. */
  marginBps: amountOrNoData,
  /**
   * Falta registro de custo ou de receita: a margem fica `null` ou, só com o
   * classificador estimado pelo pior caso, é uma estimativa. Consumo que aguarda
   * o acerto não conta aqui (ver `usage_cost_pending`). Câmbio e taxas por
   * lançar não contam aqui (ver `parameters`).
   */
  marginIncomplete: z.boolean(),
});
export type ReportAmounts = z.infer<typeof reportAmountsSchema>;

export const reportRowSchema = reportAmountsSchema.extend({ bucket: reportBucketSchema });
export type ReportRow = z.infer<typeof reportRowSchema>;

/** Por que o mês pode estar incompleto. */
export const reportWarningCodeSchema = z.enum([
  /** O mês ainda não terminou. */
  'month_in_progress',
  /** Mês anterior ao registro de classificador e imagem: custo e margem sem dado. */
  'cost_not_recorded',
  /** O registro começou neste mês: falta o custo anterior a ele, sem dado como acima. */
  'cost_partially_recorded',
  /** Há chamada do classificador sem custo informado, contada pelo pior caso. */
  'classifier_cost_estimated',
  /** Só informativo: há consumo feito no mês aguardando o acerto, fora do custo e da margem. */
  'usage_cost_pending',
  /** Há lançamento de consumo sem custo: `usageNanoUsd` sem dado. */
  'usage_without_cost',
  /** Há estorno sem custo: só o `refundedNanoUsd` fica sem dado. */
  'refund_without_cost',
  /** Há imagem grátis sem custo informado: `freeImageNanoUsd` sem dado. */
  'free_image_without_cost',
  /** Há imagem paga cujo custo nunca chegará ao ledger: `usageNanoUsd` sem dado. */
  'paid_image_without_cost',
  /** Há pagamento sem valor em reais: receita sem dado. */
  'payment_without_amount',
  /** Há registro malformado (o id vai no log): o valor da linha dele fica sem dado. */
  'invalid_document',
]);
export type ReportWarningCode = z.infer<typeof reportWarningCodeSchema>;

export const reportWarningSchema = z.object({
  code: reportWarningCodeSchema,
  /** Quantos registros causaram o aviso; `null` no aviso que é do mês inteiro. */
  count: z.number().int().positive().nullable(),
});
export type ReportWarning = z.infer<typeof reportWarningSchema>;

const imageCountSchema = z.object({
  count: z.number().int(),
  /** Quantas não têm custo informado (fora do `costNanoUsd`). */
  withoutCost: z.number().int(),
  costNanoUsd: amount,
});

/** `GET /admin/reports/monthly/:month` (#135), só para o papel `admin`. */
export const monthlyReportSchema = z.object({
  month: reportMonthSchema,
  parameters: monthlyParametersSchema,
  /** Primeiro registro de classificador ou imagem; `null` sem nenhum. */
  recordingStartedAt: z.iso.datetime().nullable(),
  rows: z.array(reportRowSchema),
  /** Soma das linhas; `null` quando alguma linha não tem o dado. */
  total: reportAmountsSchema,
  /** Informativo; `null` quando o mês é anterior ao registro. */
  images: z.object({ free: imageCountSchema, paid: imageCountSchema }).nullable(),
  warnings: z.array(reportWarningSchema),
});
export type MonthlyReport = z.infer<typeof monthlyReportSchema>;

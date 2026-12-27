import {
  EMPTY_MONTHLY_PARAMETERS,
  type MonthlyReport,
  type ReportAmounts,
  type ReportBucket,
  type ReportRow,
} from '@ai-chat/shared';

/** Linha sem nada no mês: zero de fato, não "sem dado". */
export const ZERO_AMOUNTS: ReportAmounts = {
  revenueBrlCents: 0,
  revenueNanoUsd: 0,
  usageNanoUsd: 0,
  absorbedNanoUsd: 0,
  refundedNanoUsd: 0,
  classifierNanoUsd: 0,
  freeImageNanoUsd: 0,
  totalCostNanoUsd: 0,
  totalCostBrlCents: 0,
  paymentFeeBrlCents: 0,
  taxBrlCents: 0,
  marginBrlCents: 0,
  marginBps: null,
  marginIncomplete: false,
};

export function row(bucket: ReportBucket, amounts: Partial<ReportAmounts> = {}): ReportRow {
  return { bucket, ...ZERO_AMOUNTS, ...amounts };
}

/** Mês fechado, com câmbio e taxas lançados e todas as linhas com dado. */
export const FULL_REPORT: MonthlyReport = {
  month: '2026-11',
  parameters: { brlPerUsdE4: 54_000, openrouterFeeBps: 550, paymentFeeBps: 399, taxBps: 600 },
  recordingStartedAt: '2026-10-02T13:00:00.000Z',
  rows: [
    row('free', {
      totalCostNanoUsd: 12_340_000_000,
      totalCostBrlCents: 7031,
      marginBrlCents: -7031,
    }),
    row('plus', {
      revenueBrlCents: 300_000,
      revenueNanoUsd: 555_550_000_000,
      totalCostNanoUsd: 98_765_000_000,
      totalCostBrlCents: 56_266,
      paymentFeeBrlCents: 11_970,
      taxBrlCents: 18_000,
      marginBrlCents: 213_764,
      marginBps: 7125,
    }),
    row('pro', {
      revenueBrlCents: 900_000,
      revenueNanoUsd: 1_666_660_000_000,
      totalCostNanoUsd: 401_000_000_000,
      totalCostBrlCents: 228_450,
      paymentFeeBrlCents: 35_910,
      taxBrlCents: 54_000,
      marginBrlCents: 581_640,
      marginBps: 6462,
    }),
    row('no_plan', {
      totalCostNanoUsd: 1_500_000_000,
      totalCostBrlCents: 855,
      marginBrlCents: -855,
    }),
    row('top_ups', {
      revenueBrlCents: 50_000,
      revenueNanoUsd: 92_590_000_000,
      paymentFeeBrlCents: 1995,
      taxBrlCents: 3000,
      marginBrlCents: 45_005,
      marginBps: 9001,
    }),
  ],
  total: {
    ...ZERO_AMOUNTS,
    revenueBrlCents: 1_250_000,
    revenueNanoUsd: 2_314_800_000_000,
    totalCostNanoUsd: 513_605_000_000,
    totalCostBrlCents: 292_602,
    paymentFeeBrlCents: 49_875,
    taxBrlCents: 75_000,
    marginBrlCents: 832_523,
    marginBps: 6660,
  },
  images: null,
  warnings: [],
};

/** Mês em andamento, sem câmbio e taxas e com dado faltante. */
export const PARTIAL_REPORT: MonthlyReport = {
  ...FULL_REPORT,
  month: '2026-12',
  parameters: EMPTY_MONTHLY_PARAMETERS,
  rows: FULL_REPORT.rows.map((r) => ({
    ...r,
    totalCostBrlCents: null,
    paymentFeeBrlCents: null,
    taxBrlCents: null,
    marginBrlCents: null,
    marginBps: null,
    ...(r.bucket === 'plus' ? { revenueBrlCents: null, marginIncomplete: true } : {}),
  })),
  total: {
    ...FULL_REPORT.total,
    revenueBrlCents: null,
    totalCostBrlCents: null,
    paymentFeeBrlCents: null,
    taxBrlCents: null,
    marginBrlCents: null,
    marginBps: null,
    marginIncomplete: true,
  },
  warnings: [
    { code: 'month_in_progress', count: null },
    { code: 'usage_cost_pending', count: 3 },
    { code: 'payment_without_amount', count: 1 },
    { code: 'invalid_document', count: 2 },
  ],
};

/** Mês sem custo nem receita. */
export const EMPTY_REPORT: MonthlyReport = {
  ...FULL_REPORT,
  month: '2026-10',
  rows: FULL_REPORT.rows.map((r) => row(r.bucket)),
  total: ZERO_AMOUNTS,
};

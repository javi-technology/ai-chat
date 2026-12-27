import type { MonthlyParameters, ReportAmounts } from '@ai-chat/shared';

/** O que o mês traz de cada linha, antes de câmbio e taxas. */
export type RowInputs = Pick<
  ReportAmounts,
  | 'revenueBrlCents'
  | 'usageNanoUsd'
  | 'absorbedNanoUsd'
  | 'refundedNanoUsd'
  | 'classifierNanoUsd'
  | 'freeImageNanoUsd'
> & {
  /** Parte do custo é estimativa (classificador sem custo informado). */
  estimated: boolean;
};

const BPS = 10_000n;
/** R$/US$ em décimos de milésimo × nano-USD → centavos: 10^4 × 10^9 ÷ 10^2. */
const E4_NANO_PER_CENT = 100_000_000_000n;

function toSafeNumber(value: bigint): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result)) throw new RangeError('Valor do relatório fora da faixa.');
  return result;
}

/** Divisão inteira para baixo, também com negativo (o BigInt trunca para zero). */
function floorDiv(value: bigint, divisor: bigint): number {
  const quotient = value / divisor;
  return toSafeNumber(value < 0n && value % divisor !== 0n ? quotient - 1n : quotient);
}

function ceilDiv(value: bigint, divisor: bigint): number {
  return 0 - floorDiv(-value, divisor);
}

/** Resultado só com todos os dados; faltando um, "sem dado". */
function whenKnown<T extends readonly number[]>(
  values: { readonly [K in keyof T]: T[K] | null },
  compute: (...known: T) => number,
): number | null {
  return values.includes(null) ? null : compute(...(values as unknown as T));
}

function percentOf(cents: number, bps: number): number {
  return ceilDiv(BigInt(cents) * BigInt(bps), BPS);
}

function marginBpsOf(margin: number | null, revenue: number | null): number | null {
  return margin === null || revenue === null || revenue <= 0
    ? null
    : floorDiv(BigInt(margin) * BPS, BigInt(revenue));
}

/**
 * Valores da linha em inteiros (#135). Custo, taxas e impostos arredondam para
 * cima e receita em dólar e percentual para baixo, como no resto do billing: a
 * margem nunca aparece maior que a real. Campo sem dado deixa sem dado o que
 * depende dele.
 */
export function rowAmounts(
  { estimated, ...inputs }: RowInputs,
  parameters: MonthlyParameters,
): ReportAmounts {
  const { revenueBrlCents: revenue, usageNanoUsd, classifierNanoUsd, freeImageNanoUsd } = inputs;
  const { brlPerUsdE4, openrouterFeeBps, paymentFeeBps, taxBps } = parameters;

  const totalCostNanoUsd = whenKnown<[number, number, number]>(
    [usageNanoUsd, classifierNanoUsd, freeImageNanoUsd],
    (usage, classifier, freeImage) =>
      toSafeNumber(BigInt(usage) + BigInt(classifier) + BigInt(freeImage)),
  );
  const totalCostBrlCents = whenKnown<[number, number, number]>(
    [totalCostNanoUsd, brlPerUsdE4, openrouterFeeBps],
    (cost, rate, fee) =>
      ceilDiv(BigInt(cost) * BigInt(rate) * (BPS + BigInt(fee)), E4_NANO_PER_CENT * BPS),
  );
  const paymentFeeBrlCents = whenKnown<[number, number]>([revenue, paymentFeeBps], percentOf);
  const taxBrlCents = whenKnown<[number, number]>([revenue, taxBps], percentOf);
  const marginBrlCents = whenKnown<[number, number, number, number]>(
    [revenue, totalCostBrlCents, paymentFeeBrlCents, taxBrlCents],
    (received, cost, fee, tax) => received - cost - fee - tax,
  );
  return {
    ...inputs,
    revenueNanoUsd: whenKnown<[number, number]>([revenue, brlPerUsdE4], (received, rate) =>
      floorDiv(BigInt(received) * E4_NANO_PER_CENT, BigInt(rate)),
    ),
    totalCostNanoUsd,
    totalCostBrlCents,
    paymentFeeBrlCents,
    taxBrlCents,
    marginBrlCents,
    marginBps: marginBpsOf(marginBrlCents, revenue),
    marginIncomplete: estimated || revenue === null || totalCostNanoUsd === null,
  };
}

function sumOf(values: readonly number[]): number {
  return toSafeNumber(values.reduce((sum, value) => sum + BigInt(value), 0n));
}

/** Soma das linhas já arredondadas: a tabela fecha com o total. */
export function sumRows(rows: readonly ReportAmounts[]): ReportAmounts {
  const known = (field: Exclude<keyof ReportAmounts, 'marginIncomplete'>): number | null => {
    const values = rows.map((row) => row[field]);
    return values.every((value) => value !== null) ? sumOf(values) : null;
  };
  const revenueBrlCents = known('revenueBrlCents');
  const marginBrlCents = known('marginBrlCents');
  return {
    revenueBrlCents,
    revenueNanoUsd: known('revenueNanoUsd'),
    usageNanoUsd: known('usageNanoUsd'),
    absorbedNanoUsd: sumOf(rows.map((row) => row.absorbedNanoUsd)),
    refundedNanoUsd: known('refundedNanoUsd'),
    classifierNanoUsd: known('classifierNanoUsd'),
    freeImageNanoUsd: known('freeImageNanoUsd'),
    totalCostNanoUsd: known('totalCostNanoUsd'),
    totalCostBrlCents: known('totalCostBrlCents'),
    paymentFeeBrlCents: known('paymentFeeBrlCents'),
    taxBrlCents: known('taxBrlCents'),
    marginBrlCents,
    marginBps: marginBpsOf(marginBrlCents, revenueBrlCents),
    marginIncomplete: rows.some((row) => row.marginIncomplete),
  };
}

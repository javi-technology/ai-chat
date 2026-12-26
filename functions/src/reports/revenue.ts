import type { Firestore } from 'firebase-admin/firestore';
import type { ReportBucket } from '@ai-chat/shared';
import { addMonths } from '../billing/lots';
import { STRIPE_PAYMENTS, type StripePayment } from '../payments/charges';
import { addTo, type BucketTotals } from './bucket-totals';
import { monthOf, monthRange } from './month';

const MONTHS_PER_YEAR = 12;

/** Quando cada parte do pagamento vira receita; `cents` é `null` sem valor em reais. */
function installments(payment: StripePayment): { atMs: number; cents: number | null }[] {
  const { amountBrlCents: total, periodStartMs, paidAtMs } = payment;
  if (payment.kind === 'top_up') return [{ atMs: paidAtMs, cents: total }];
  const startMs = periodStartMs ?? paidAtMs;
  if (payment.interval !== 'year') return [{ atMs: startMs, cents: total }];
  return Array.from({ length: MONTHS_PER_YEAR }, (_, k) => {
    // Centavos que não dividem por 12: um a mais nas primeiras parcelas.
    const cents =
      total === null
        ? null
        : Math.floor(total / MONTHS_PER_YEAR) + (k < total % MONTHS_PER_YEAR ? 1 : 0);
    return { atMs: addMonths(startMs, k), cents };
  });
}

/**
 * Receita do pagamento reconhecida no mês, em centavos (#135): mensal inteiro
 * no mês em que o período começa; anual em 12 parcelas mensais; recarga no mês
 * do pagamento. Reembolso ou contestação cancela as parcelas seguintes e entra
 * negativo no mês em que ocorreu, no valor já reconhecido: mês fechado não muda.
 * `null`: há parcela no mês, mas o pagamento não tem valor em reais.
 */
export function recognizedInMonth(payment: StripePayment, month: string): number | null {
  const reversedAtMs = payment.reversal?.atMs ?? Infinity;
  const recognized = installments(payment).filter(({ atMs }) => atMs <= reversedAtMs);
  const parts = recognized.filter(({ atMs }) => monthOf(atMs) === month);
  if (payment.reversal && monthOf(reversedAtMs) === month) {
    parts.push(
      ...recognized.map(({ cents }) => ({
        atMs: reversedAtMs,
        cents: cents === null ? null : 0 - cents,
      })),
    );
  }
  let sum = 0;
  for (const { cents } of parts) {
    if (cents === null) return null;
    sum += cents;
  }
  return sum;
}

export interface MonthlyRevenue {
  /** Por linha; `null` quando algum pagamento dela não tem valor em reais. */
  byBucket: BucketTotals;
  /** Pagamentos do mês sem valor em reais. */
  withoutAmount: number;
}

/** Recarga é gravada sem plano e nunca é atribuída a um. */
function bucketOfPayment({ kind, planId }: StripePayment): ReportBucket {
  return kind === 'top_up' ? 'top_ups' : (planId ?? 'no_plan');
}

/**
 * Soma os pagamentos já gravados pelo webhook em `stripePayments`; nunca chama
 * a Stripe. Três consultas de um campo só (índice automático): pagamentos que
 * podem ter parcela no mês, pelo início do período ou, sem ele, pela data do
 * pagamento (as mesmas referências de `installments`), e reversões do mês.
 */
export async function readMonthlyRevenue(db: Firestore, month: string): Promise<MonthlyRevenue> {
  const { startMs, endMs } = monthRange(month);
  const firstInstallment = addMonths(startMs, -MONTHS_PER_YEAR);
  const payments = db.collection(STRIPE_PAYMENTS);
  const between = (field: string, from: number) =>
    payments.where(field, '>=', from).where(field, '<', endMs).get();
  const snapshots = await Promise.all([
    between('periodStartMs', firstInstallment),
    between('paidAtMs', firstInstallment),
    between('reversal.atMs', startMs),
  ]);
  const unique = new Map(
    snapshots.flatMap(({ docs }) => docs.map((doc) => [doc.id, doc.data() as StripePayment])),
  );
  const revenue: MonthlyRevenue = { byBucket: {}, withoutAmount: 0 };
  for (const payment of unique.values()) {
    const cents = recognizedInMonth(payment, month);
    if (cents === null) revenue.withoutAmount += 1;
    addTo(revenue.byBucket, bucketOfPayment(payment), cents);
  }
  return revenue;
}

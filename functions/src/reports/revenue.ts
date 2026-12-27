import type { DocumentData, Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { paidPlanIdSchema, type ReportBucket } from '@ai-chat/shared';
import { addMonths } from '../billing/lots';
import { STRIPE_PAYMENTS, type StripePayment } from '../payments/charges';
import { addTo, type BucketTotals } from './bucket-totals';
import { amountOrNull, MAX_PAYMENT_BRL_CENTS, type ReportIssues } from './issues';
import { monthOf, monthRange } from './month';
import { undatedDocs } from './undated';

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

const intervalSchema = z.enum(['month', 'year']);
/** Também recusa `NaN` e instante que nenhuma data representa. */
const instantSchema = z.number().int().min(0).max(8_640_000_000_000_000);

function instantOrNull(value: unknown): number | null {
  const parsed = instantSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

interface ParsedPayment {
  payment: StripePayment;
  bucket: ReportBucket;
  /** Falta o que diz em que mês e quanto conta: só se sabe que pode afetar o mês. */
  malformed: boolean;
  /** O valor em reais não é um número nem o `null` gravado para outra moeda. */
  badAmount: boolean;
}

/**
 * Lê o pagamento sem confiar no formato: um documento malformado não pode
 * derrubar o relatório nem sumir dele. O ilegível conta como anual, sem valor e
 * sem reversão: fica sem dado em todo mês que poderia cobrir.
 */
function parsePayment(data: DocumentData): ParsedPayment {
  const { kind, interval, reversal, amountBrlCents } = data as Record<string, unknown>;
  const periodStartMs = instantOrNull(data['periodStartMs']);
  const paidAtMs = instantOrNull(data['paidAtMs']);
  const plan = paidPlanIdSchema.safeParse(data['planId']);
  const topUp = kind === 'top_up';
  const parsedInterval = intervalSchema.safeParse(interval);
  const reversedAtMs = instantOrNull((reversal as { atMs?: unknown } | null | undefined)?.atMs);
  const reversed = reversal !== null && reversal !== undefined;
  const amount = amountOrNull(amountBrlCents, MAX_PAYMENT_BRL_CENTS);
  const malformed =
    (topUp ? paidAtMs === null : kind !== 'subscription' || !parsedInterval.success) ||
    (periodStartMs === null && paidAtMs === null) ||
    // Data gravada mas ilegível; ausente, vale o início do período.
    (paidAtMs === null && (data['paidAtMs'] ?? null) !== null) ||
    (reversed && reversedAtMs === null);
  return {
    payment: {
      ...(data as StripePayment),
      kind: topUp && !malformed ? 'top_up' : 'subscription',
      interval: malformed ? 'year' : (parsedInterval.data ?? null),
      periodStartMs,
      paidAtMs: paidAtMs ?? periodStartMs ?? 0,
      amountBrlCents: malformed ? null : amount,
      reversal: malformed || !reversed ? null : (reversal as StripePayment['reversal']),
    },
    // Recarga é gravada sem plano e nunca é atribuída a um.
    bucket: topUp ? 'top_ups' : plan.success ? plan.data : 'no_plan',
    malformed,
    badAmount: amount === null && amountBrlCents !== null,
  };
}

/**
 * Soma, por linha, os pagamentos já gravados pelo webhook em `stripePayments`;
 * nunca chama a Stripe. Consultas de um campo só (índice automático):
 * pagamentos que podem ter parcela no mês, pelo início do período ou, sem ele,
 * pela data do pagamento (as mesmas referências de `installments`), e reversões
 * do mês; mais os que não têm data nenhuma, que contam em todo mês. `null` na
 * linha com algum pagamento sem valor.
 */
export async function readMonthlyRevenue(
  db: Firestore,
  month: string,
  issues: ReportIssues,
): Promise<BucketTotals> {
  const { startMs, endMs } = monthRange(month);
  const firstInstallment = addMonths(startMs, -MONTHS_PER_YEAR);
  const payments = db.collection(STRIPE_PAYMENTS);
  const between = async (field: string, from: number) =>
    (await payments.where(field, '>=', from).where(field, '<', endMs).get()).docs;
  const found = await Promise.all([
    between('periodStartMs', firstInstallment),
    between('paidAtMs', firstInstallment),
    between('reversal.atMs', startMs),
    undatedDocs(db, STRIPE_PAYMENTS, 'paidAtMs', 0),
  ]);
  const unique = new Map(found.flatMap((docs) => docs.map((doc) => [doc.id, doc.data()])));
  const revenue: BucketTotals = {};
  for (const [id, data] of unique) {
    const { payment, bucket, malformed, badAmount } = parsePayment(data);
    const undated = payment.periodStartMs === null && instantOrNull(data['paidAtMs']) === null;
    const cents = undated ? null : recognizedInMonth(payment, month);
    addTo(revenue, bucket, cents);
    if (cents !== null) continue;
    if (malformed) issues.malformed('invalid_document', STRIPE_PAYMENTS, id);
    else if (badAmount) issues.malformed('payment_without_amount', STRIPE_PAYMENTS, id);
    else issues.add('payment_without_amount');
  }
  return revenue;
}

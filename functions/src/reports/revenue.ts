import type { DocumentData, Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';
import { paidPlanIdSchema, type ReportBucket } from '@ai-chat/shared';
import { addMonths } from '../billing/lots';
import { STRIPE_PAYMENTS, type StripePayment } from '../payments/charges';
import { addTo, type BucketTotals } from './bucket-totals';
import { instantOrNull } from './instant';
import { amountOrNull, MAX_PAYMENT_BRL_CENTS, type ReportIssues } from './issues';
import { monthOf } from './month';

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

interface ParsedPayment {
  payment: StripePayment;
  bucket: ReportBucket;
  /** Falta o que diz em que mês e quanto conta: só se sabe que pode afetar o mês. */
  malformed: boolean;
  /** Alguma data ilegível, ou nenhuma: inválido no relatório de todo mês. */
  undated: boolean;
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
  const reversed = reversal !== null && reversal !== undefined;
  // Cada data é lida uma vez; ausente é só falta de dado, menos na reversão.
  const periodStartMs = instantOrNull(data['periodStartMs'], 'number');
  const paidAtMs = instantOrNull(data['paidAtMs'], 'number');
  const reversedAtMs = reversed
    ? instantOrNull((reversal as { atMs?: unknown }).atMs, 'number')
    : null;
  const plan = paidPlanIdSchema.safeParse(data['planId']);
  const topUp = kind === 'top_up';
  const parsedInterval = intervalSchema.safeParse(interval);
  const amount = amountOrNull(amountBrlCents, MAX_PAYMENT_BRL_CENTS);
  const undated =
    (periodStartMs === null && (data['periodStartMs'] ?? null) !== null) ||
    (paidAtMs === null &&
      (topUp || periodStartMs === null || (data['paidAtMs'] ?? null) !== null)) ||
    (reversed && reversedAtMs === null);
  const malformed = undated || (!topUp && (kind !== 'subscription' || !parsedInterval.success));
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
    undated,
    badAmount: amount === null && amountBrlCents !== null,
  };
}

/** Só o que o relatório usa: o uid nem sai do banco. */
const PAYMENT_FIELDS = [
  'kind',
  'interval',
  'planId',
  'periodStartMs',
  'paidAtMs',
  'amountBrlCents',
  'reversal',
];

/**
 * Soma, por linha, os pagamentos já gravados pelo webhook em `stripePayments`;
 * nunca chama a Stripe. Lê a coleção inteira uma vez: consulta por data não acha
 * a ilegível (fração, outro tipo, fora do intervalo). Cada pagamento tem um
 * destino só: a soma dos meses das parcelas ou, com data ilegível, o aviso
 * `invalid_document` em todo mês. `null` na linha com algum pagamento sem valor.
 */
export async function readMonthlyRevenue(
  db: Firestore,
  month: string,
  issues: ReportIssues,
): Promise<BucketTotals> {
  const revenue: BucketTotals = {};
  const payments = db
    .collection(STRIPE_PAYMENTS)
    .select(...PAYMENT_FIELDS)
    .stream() as AsyncIterable<QueryDocumentSnapshot>;
  for await (const doc of payments) {
    const { payment, bucket, malformed, undated, badAmount } = parsePayment(doc.data());
    const cents = undated ? null : recognizedInMonth(payment, month);
    addTo(revenue, bucket, cents);
    if (cents !== null) continue;
    if (malformed) issues.malformed('invalid_document', STRIPE_PAYMENTS, doc.id);
    else if (badAmount) issues.malformed('payment_without_amount', STRIPE_PAYMENTS, doc.id);
    else issues.add('payment_without_amount');
  }
  return revenue;
}

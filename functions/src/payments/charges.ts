import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { reversePaymentCredits } from '../billing/reversal';
import {
  billingAccountRef,
  canceledLocally,
  inForce,
  updateAccount,
  type BillingAccount,
} from './accounts';
import { annualMonthStarts } from './annual';
import type { BillingInterval, PaidPlanId } from './entitlement';
import type { StripeGateway } from './gateway';
import { planMonthLotId } from './plan-allowance';

/**
 * Cobrança paga pela Stripe (#10), em `stripePayments/{paymentIntentId}`:
 * liga o pagamento (que o reembolso e a contestação citam) ao usuário e ao
 * que ele comprou. Só as Functions leem e escrevem.
 */
export interface StripePayment {
  uid: string;
  kind: 'subscription' | 'top_up';
  /** Fatura (assinatura) ou sessão de checkout (recarga). */
  objectId: string;
  subscriptionId: string | null;
  planId: PaidPlanId | null;
  interval: BillingInterval | null;
  periodStartMs: number | null;
  periodEndMs: number | null;
  /** Primeira cobrança da assinatura, ou recarga: a que o CDC permite reembolsar. */
  firstCharge: boolean;
  paidAtMs: number;
  amountBrlCents: number | null;
  /** Reembolso ou contestação já aplicados; `null` enquanto não houver. */
  reversal: { cause: 'refund' | 'dispute'; eventId: string; atMs: number } | null;
}

/** Prazo do arrependimento (CDC, art. 49): 7 dias corridos do pagamento. */
export const REFUND_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** Coleção das cobranças pagas; o relatório mensal (#135) também lê. */
export const STRIPE_PAYMENTS = 'stripePayments';

export function stripePaymentRef(db: Firestore, paymentIntentId: string) {
  return db.doc(`${STRIPE_PAYMENTS}/${paymentIntentId}`);
}

export async function readStripePayment(
  db: Firestore,
  paymentIntentId: string,
): Promise<StripePayment | null> {
  const data = (await stripePaymentRef(db, paymentIntentId).get()).data();
  return data ? (data as StripePayment) : null;
}

/** Grava a cobrança uma vez; o reenvio do evento não apaga a reversão já aplicada. */
export async function recordPayment(
  db: Firestore,
  paymentIntentId: string,
  payment: Omit<StripePayment, 'reversal'>,
): Promise<void> {
  const ref = stripePaymentRef(db, paymentIntentId);
  await db.runTransaction(async (tx) => {
    if ((await tx.get(ref)).exists) return;
    tx.set(ref, { ...payment, reversal: null });
  });
}

/** Pacotes de franquia que a cobrança da assinatura concedeu (no anual, os 12 meses). */
function lotIdsOf(payment: StripePayment): string[] {
  const { subscriptionId, planId, periodStartMs, periodEndMs, interval } = payment;
  if (payment.kind !== 'subscription' || subscriptionId === null || periodStartMs === null) {
    return [];
  }
  if (interval !== 'year' || planId === null || periodEndMs === null) {
    return [planMonthLotId(subscriptionId, periodStartMs)];
  }
  const cycle = {
    subscriptionId,
    invoiceId: payment.objectId,
    eventId: '',
    planId,
    periodStartMs,
    periodEndMs,
  };
  return annualMonthStarts(cycle).map((start) => planMonthLotId(subscriptionId, start));
}

/**
 * Assinaturas que a reversão encerra: a da cobrança, no reembolso ou na
 * contestação da assinatura; na contestação, também a vigente da conta,
 * quando é outra e ainda está em vigor (a contestação rebaixa a conta).
 */
async function subscriptionsToCancel(
  db: Firestore,
  payment: StripePayment,
  cause: 'refund' | 'dispute',
): Promise<string[]> {
  const ids =
    payment.kind === 'subscription' && payment.subscriptionId ? [payment.subscriptionId] : [];
  if (cause !== 'dispute') return ids;
  const account = ((await billingAccountRef(db, payment.uid).get()).data() ?? {}) as BillingAccount;
  const current = account.stripe;
  if (current && inForce(current) && !ids.includes(current.subscriptionId)) {
    ids.push(current.subscriptionId);
  }
  return ids;
}

export interface ReversePaymentInput {
  paymentIntentId: string;
  cause: 'refund' | 'dispute';
  /** Evento da Stripe ou id do reembolso pelo suporte: rastro no ledger. */
  eventId: string;
}

/**
 * Reembolso ou contestação de uma cobrança (#10, bloco 5). Reembolso da
 * assinatura ou qualquer contestação rebaixa para o Free: cancela a
 * assinatura na Stripe na hora. Em todos os casos, retira os créditos não
 * usados daquela cobrança (`reversePaymentCredits`), sem saldo negativo.
 * Contestação ganha depois não devolve nada automaticamente. Idempotente:
 * a cobrança já revertida não é revertida de novo (`duplicate`).
 */
export async function reversePayment(
  { db, gateway, now }: { db: Firestore; gateway: StripeGateway; now: () => Date },
  { paymentIntentId, cause, eventId }: ReversePaymentInput,
): Promise<'processed' | 'duplicate' | 'payment_not_found'> {
  const payment = await readStripePayment(db, paymentIntentId);
  if (payment === null) return 'payment_not_found';
  if (payment.reversal !== null) return 'duplicate';

  for (const subscriptionId of await subscriptionsToCancel(db, payment, cause)) {
    await gateway.cancelSubscriptionNow(subscriptionId);
    await updateAccount(db, payment.uid, now(), (account) =>
      account.stripe?.subscriptionId === subscriptionId ? canceledLocally(account) : account,
    );
  }
  await reversePaymentCredits(db, {
    uid: payment.uid,
    reversalId: `reversal-${paymentIntentId}`,
    cause,
    lotIds: lotIdsOf(payment),
    ...(payment.kind === 'top_up' ? { topUpRequestId: `topup-${payment.objectId}` } : {}),
    reference: { gatewayEventId: eventId, gatewayObjectId: paymentIntentId },
    now: now(),
  });
  await stripePaymentRef(db, paymentIntentId).update({
    reversal: { cause, eventId, atMs: now().getTime() },
    reversedAt: Timestamp.fromDate(now()),
  });
  logger.info('billing.payment_reversed', { uid: payment.uid, cause, kind: payment.kind });
  return 'processed';
}

import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type Stripe from 'stripe';
import { creditStripeTopUp } from '../billing/credits';
import { paymentNotRecordedError } from '../errors';
import { creditDueAnnualMonths, syncSubscription, updateAccount } from './accounts';
import { recordPayment, reversePayment } from './charges';
import type { AnnualCycle } from './annual';
import type { StripeGateway } from './gateway';
import { creditPlanMonth } from './plan-allowance';
import { readPriceCatalog } from './prices';
import { invoiceCycle, subscriptionSnapshot, type InvoiceCycle } from './stripe-mapper';

export interface WebhookDeps {
  db: Firestore;
  gateway: StripeGateway;
  now: () => Date;
}

/** Resultado gravado em `stripeEvents/{id}`: vocabulário fechado, sem payload. */
type Outcome =
  'processed' | 'ignored' | 'stale' | 'superseded' | 'uid_not_found' | 'payment_not_found';

function idOf(value: string | { id: string } | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  return typeof value === 'string' ? value : value.id;
}

/** Usuário do cliente da Stripe (`stripeCustomers/{customerId}`, gravado no checkout). */
async function uidOfCustomer(db: Firestore, customerId: string | null): Promise<string | null> {
  if (customerId === null) return null;
  const uid: unknown = (await db.doc(`stripeCustomers/${customerId}`).get()).get('uid');
  return typeof uid === 'string' && uid !== '' ? uid : null;
}

async function applySubscription(
  { db, now }: WebhookDeps,
  subscription: Stripe.Subscription,
  eventCreated: number,
  uidHint: string | null = null,
): Promise<Outcome> {
  const snapshot = subscriptionSnapshot(subscription, await readPriceCatalog(db));
  const uid = uidHint ?? snapshot.uid ?? (await uidOfCustomer(db, snapshot.customerId));
  if (uid === null) return 'uid_not_found';
  // Antes de o evento mudar a assinatura, os meses do anual já iniciados
  // entram pelo estado anterior (#111): quem não abriu o app não os perde.
  await creditDueAnnualMonths(db, uid, now());
  const result = await syncSubscription(db, { uid, snapshot, eventCreated, now: now() });
  return result === 'applied' ? 'processed' : result;
}

/**
 * Pacote de franquia do ciclo pago (#10), com a fatura e o evento no
 * lançamento. No anual, só o primeiro mês: o ciclo fica em `annualCycle` e os
 * outros 11 entram sob demanda (#111, `creditDueAnnualMonths`).
 */
async function creditCycle(
  { db, now }: WebhookDeps,
  uid: string,
  cycle: InvoiceCycle,
  eventId: string,
): Promise<void> {
  if (cycle.interval === 'year') {
    const annualCycle: AnnualCycle = {
      subscriptionId: cycle.subscriptionId,
      invoiceId: cycle.invoiceId,
      eventId,
      planId: cycle.planId,
      periodStartMs: cycle.periodStartMs,
      periodEndMs: cycle.periodEndMs,
    };
    await updateAccount(db, uid, now(), (account) =>
      (account.annualCycle?.periodStartMs ?? -Infinity) > cycle.periodStartMs
        ? account
        : { ...account, annualCycle },
    );
  }
  await creditPlanMonth(db, {
    uid,
    subscriptionId: cycle.subscriptionId,
    planId: cycle.planId,
    monthStartMs: cycle.periodStartMs,
    reference: { gatewayEventId: eventId, gatewayObjectId: cycle.invoiceId },
    now: now(),
  });
}

/** Liga o pagamento da fatura ao ciclo, para o reembolso e a contestação. */
async function recordInvoicePayment(
  { db, gateway }: WebhookDeps,
  uid: string,
  invoice: Stripe.Invoice,
  cycle: InvoiceCycle,
  eventCreated: number,
): Promise<void> {
  const paymentIntentId = await gateway.invoicePaymentIntent(cycle.invoiceId);
  if (paymentIntentId === null) return;
  const paidAt = invoice.status_transitions.paid_at ?? eventCreated;
  await recordPayment(db, paymentIntentId, {
    uid,
    kind: 'subscription',
    objectId: cycle.invoiceId,
    subscriptionId: cycle.subscriptionId,
    planId: cycle.planId,
    interval: cycle.interval,
    periodStartMs: cycle.periodStartMs,
    periodEndMs: cycle.periodEndMs,
    firstCharge: invoice.billing_reason === 'subscription_create',
    paidAtMs: paidAt * 1000,
    amountBrlCents: invoice.currency === 'brl' ? invoice.amount_paid : null,
  });
}

async function handleInvoice(deps: WebhookDeps, event: Stripe.Event, paid: boolean) {
  const invoice = event.data.object as Stripe.Invoice;
  const cycle = invoiceCycle(invoice, await readPriceCatalog(deps.db));
  if (cycle === null) return 'ignored';
  const subscription = await deps.gateway.retrieveSubscription(cycle.subscriptionId);
  const uid = cycle.uid ?? (await uidOfCustomer(deps.db, idOf(subscription.customer) ?? null));
  if (uid === null) return 'uid_not_found';
  const outcome = await applySubscription(deps, subscription, event.created, uid);
  if (paid) {
    await creditCycle(deps, uid, cycle, event.id);
    await recordInvoicePayment(deps, uid, invoice, cycle, event.created);
  }
  return outcome;
}

/**
 * Recarga paga (#10): o cartão chega pago no `checkout.session.completed`; o
 * Pix chega `unpaid` nele e pago no `checkout.session.async_payment_succeeded`.
 * Credita pela versão do fator gravada no checkout; sessão que não é recarga
 * do app (sem a versão, outra moeda) é ignorada.
 */
async function handleTopUp(
  { db }: WebhookDeps,
  session: Stripe.Checkout.Session,
  eventId: string,
  eventCreated: number,
): Promise<Outcome> {
  const metadata = session.metadata ?? {};
  const conversionRateId = metadata['conversionRateId'];
  const uid = session.client_reference_id ?? metadata['uid'] ?? null;
  const amountBrlCents = session.amount_total;
  if (
    metadata['kind'] !== 'top_up' ||
    !conversionRateId ||
    !uid ||
    session.currency !== 'brl' ||
    typeof amountBrlCents !== 'number' ||
    amountBrlCents <= 0
  ) {
    return 'ignored';
  }
  if (session.payment_status !== 'paid') return 'ignored';
  await creditStripeTopUp(db, {
    uid,
    sessionId: session.id,
    amountBrlCents,
    conversionRateId,
    reference: { gatewayEventId: eventId, gatewayObjectId: session.id },
  });
  const paymentIntentId = idOf(session.payment_intent);
  if (paymentIntentId !== null) {
    await recordPayment(db, paymentIntentId, {
      uid,
      kind: 'top_up',
      objectId: session.id,
      subscriptionId: null,
      planId: null,
      interval: null,
      periodStartMs: null,
      periodEndMs: null,
      firstCharge: true,
      paidAtMs: eventCreated * 1000,
      amountBrlCents,
    });
  }
  return 'processed';
}

async function reverse(
  deps: WebhookDeps,
  paymentIntentId: string | null,
  cause: 'refund' | 'dispute',
  eventId: string,
): Promise<Outcome> {
  if (paymentIntentId === null) return 'ignored';
  const result = await reversePayment(deps, { paymentIntentId, cause, eventId });
  if (result === 'payment_not_found' && (await belongsToApp(deps, paymentIntentId))) {
    // O registro do pagamento (invoice.paid ou checkout) ainda não chegou:
    // falha sem gravar o evento, e a Stripe reenvia depois.
    logger.warn('billing.webhook_payment_not_recorded', { cause });
    throw paymentNotRecordedError();
  }
  return result === 'duplicate' ? 'ignored' : result;
}

/** Pagamento de um usuário do app: `metadata.uid` ou cliente em `stripeCustomers`. */
async function belongsToApp({ db, gateway }: WebhookDeps, paymentIntentId: string) {
  const owner = await gateway.paymentIntentOwner(paymentIntentId);
  return owner.uid !== null || (await uidOfCustomer(db, owner.customerId)) !== null;
}

async function handle(deps: WebhookDeps, event: Stripe.Event): Promise<Outcome> {
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return applySubscription(deps, event.data.object, event.created);
    case 'checkout.session.completed': {
      const session = event.data.object;
      if (session.mode === 'payment') return handleTopUp(deps, session, event.id, event.created);
      const subscriptionId = idOf(session.subscription);
      if (session.mode !== 'subscription' || subscriptionId === null) return 'ignored';
      const subscription = await deps.gateway.retrieveSubscription(subscriptionId);
      return applySubscription(deps, subscription, event.created, session.client_reference_id);
    }
    case 'checkout.session.async_payment_succeeded':
      return handleTopUp(deps, event.data.object, event.id, event.created);
    case 'charge.refunded': {
      const charge = event.data.object;
      // Só o reembolso integral reverte; o parcial fica com o suporte.
      if (!charge.refunded) return 'ignored';
      return reverse(deps, idOf(charge.payment_intent), 'refund', event.id);
    }
    case 'charge.dispute.created':
      return reverse(deps, idOf(event.data.object.payment_intent), 'dispute', event.id);
    case 'invoice.paid':
      return handleInvoice(deps, event, true);
    case 'invoice.payment_failed':
      return handleInvoice(deps, event, false);
    default:
      return 'ignored';
  }
}

/**
 * Processa um evento verificado da Stripe (#10). Idempotente: o evento já
 * registrado em `stripeEvents/{id}` é ignorado (`duplicate`), e cada efeito
 * também é idempotente por si (ledger com id determinístico, assinatura
 * ordenada pelo `created`), então uma entrega concorrente não duplica nada.
 */
export async function processStripeEvent(
  deps: WebhookDeps,
  event: Stripe.Event,
): Promise<'processed' | 'duplicate' | 'ignored'> {
  const ref = deps.db.doc(`stripeEvents/${event.id}`);
  if ((await ref.get()).exists) return 'duplicate';
  const outcome = await handle(deps, event);
  if (outcome === 'uid_not_found') {
    logger.warn('billing.webhook_uid_not_found', { eventType: event.type });
  }
  if (outcome === 'payment_not_found') {
    logger.warn('billing.webhook_payment_not_found', { eventType: event.type });
  }
  await ref.set({
    type: event.type,
    created: event.created,
    outcome,
    processedAt: Timestamp.fromDate(deps.now()),
  });
  return outcome === 'ignored' || outcome === 'uid_not_found' || outcome === 'payment_not_found'
    ? 'ignored'
    : 'processed';
}

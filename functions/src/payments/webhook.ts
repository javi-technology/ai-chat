import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type Stripe from 'stripe';
import { creditStripeTopUp } from '../billing/credits';
import { syncSubscription, updateAccount } from './accounts';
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
type Outcome = 'processed' | 'ignored' | 'stale' | 'superseded' | 'uid_not_found';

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
  { db }: WebhookDeps,
  subscription: Stripe.Subscription,
  eventCreated: number,
  uidHint: string | null = null,
): Promise<Outcome> {
  const snapshot = subscriptionSnapshot(subscription, await readPriceCatalog(db));
  const uid = uidHint ?? snapshot.uid ?? (await uidOfCustomer(db, snapshot.customerId));
  if (uid === null) return 'uid_not_found';
  const result = await syncSubscription(db, { uid, snapshot, eventCreated });
  return result === 'applied' ? 'processed' : result;
}

/**
 * Pacote de franquia do ciclo pago (#10), com a fatura e o evento no
 * lançamento. No anual, só o primeiro mês: o ciclo fica em `annualCycle` e a
 * revisão horária concede os outros 11, um por mês.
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

async function handleInvoice(deps: WebhookDeps, event: Stripe.Event, paid: boolean) {
  const invoice = event.data.object as Stripe.Invoice;
  const cycle = invoiceCycle(invoice, await readPriceCatalog(deps.db));
  if (cycle === null) return 'ignored';
  const subscription = await deps.gateway.retrieveSubscription(cycle.subscriptionId);
  const uid = cycle.uid ?? (await uidOfCustomer(deps.db, idOf(subscription.customer) ?? null));
  if (uid === null) return 'uid_not_found';
  const outcome = await applySubscription(deps, subscription, event.created, uid);
  if (paid) await creditCycle(deps, uid, cycle, event.id);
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
  return 'processed';
}

async function handle(deps: WebhookDeps, event: Stripe.Event): Promise<Outcome> {
  switch (event.type) {
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return applySubscription(deps, event.data.object, event.created);
    case 'checkout.session.completed': {
      const session = event.data.object;
      if (session.mode === 'payment') return handleTopUp(deps, session, event.id);
      const subscriptionId = idOf(session.subscription);
      if (session.mode !== 'subscription' || subscriptionId === null) return 'ignored';
      const subscription = await deps.gateway.retrieveSubscription(subscriptionId);
      return applySubscription(deps, subscription, event.created, session.client_reference_id);
    }
    case 'checkout.session.async_payment_succeeded':
      return handleTopUp(deps, event.data.object, event.id);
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
  await ref.set({
    type: event.type,
    created: event.created,
    outcome,
    processedAt: Timestamp.fromDate(deps.now()),
  });
  return outcome === 'ignored' || outcome === 'uid_not_found' ? 'ignored' : 'processed';
}

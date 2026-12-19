import {
  Timestamp,
  type Firestore,
  type QueryDocumentSnapshot,
  type QuerySnapshot,
  type Transaction,
} from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { errorLogFields } from '../error-log';
import { planIdSchema, type PlanId } from '@ai-chat/shared';
import { currentAnnualMonth, nextAnnualMonth, type AnnualCycle } from './annual';
import type { StripeGateway } from './gateway';
import { creditPlanMonth } from './plan-allowance';
import {
  GRACE_PERIOD_MS,
  resolveEntitlement,
  type BillingAccountState,
  type BillingInterval,
  type Entitlement,
  type ManualGrant,
  type PaidPlanId,
  type StripeState,
} from './entitlement';
import type { SubscriptionSnapshot } from './stripe-mapper';

/**
 * `billingAccounts/{uid}` (#10): cliente e assinatura da Stripe, concessão
 * manual e o plano efetivo. Só as Functions leem e escrevem; o plano que o
 * resto do app usa é copiado em `users/{uid}.planId` (com `planSource`).
 */
export interface BillingAccount extends BillingAccountState {
  stripeCustomerId?: string;
  /** `created` (segundos) do último evento da Stripe aplicado: ordena os eventos. */
  lastEventCreated?: number;
  /** Troca de plano agendada para a renovação. */
  scheduledChange?: { planId: PaidPlanId; interval: BillingInterval } | null;
  manualGrant?: StoredManualGrant | null;
  /** Ciclo anual pago: a revisão concede a franquia de cada mês dele. */
  annualCycle?: AnnualCycle | null;
}

export interface StoredManualGrant extends ManualGrant {
  grantedBy: string;
  reason: string;
  grantedAtMs: number;
}

export function billingAccountRef(db: Firestore, uid: string) {
  return db.doc(`billingAccounts/${uid}`);
}

export async function readBillingAccountInTransaction(
  tx: Transaction,
  db: Firestore,
  uid: string,
): Promise<BillingAccount> {
  return (await tx.get(billingAccountRef(db, uid))).data() ?? {};
}

/** Fim da carência da assinatura em falha de pagamento; `null` sem falha. */
function graceEndOf(state: StripeState | undefined): number | null {
  if (!state || (state.status !== 'past_due' && state.status !== 'unpaid')) return null;
  return state.pastDueSinceMs === null ? null : state.pastDueSinceMs + GRACE_PERIOD_MS;
}

function earliest(a: number | null, b: number | null): number | null {
  if (a === null) return b;
  return b === null ? a : Math.min(a, b);
}

/**
 * O ciclo anual concede o mês só enquanto a assinatura dele dá o plano: a
 * concessão manual vigente tem a franquia própria (mês civil).
 */
function annualCycleInForce(
  account: BillingAccount,
  entitlement: Entitlement,
): account is BillingAccount & { annualCycle: AnnualCycle } {
  const cycle = account.annualCycle;
  return (
    !!cycle &&
    entitlement.source === 'stripe' &&
    account.stripe?.subscriptionId === cycle.subscriptionId
  );
}

/**
 * Recalcula o plano efetivo e grava a conta e o perfil na transação. Todas as
 * leituras precisam vir antes: lê o perfil aqui e só depois escreve. Sem
 * perfil (`users/{uid}`), só a conta é gravada.
 */
export async function writeAccount(
  tx: Transaction,
  db: Firestore,
  uid: string,
  account: BillingAccount,
  nowMs: number,
): Promise<void> {
  const profileRef = db.doc(`users/${uid}`);
  const profile = await tx.get(profileRef);
  const entitlement = resolveEntitlement(account, nowMs);
  const reviewAtMs = earliest(
    earliest(
      entitlement.reviewAtMs,
      annualCycleInForce(account, entitlement) ? nextAnnualMonth(account.annualCycle, nowMs) : null,
    ),
    // Mesmo com concessão manual vigente, a assinatura em falha precisa ser
    // cancelada na Stripe no fim da carência.
    graceEndOf(account.stripe),
  );
  tx.set(billingAccountRef(db, uid), {
    ...account,
    planId: entitlement.planId,
    planSource: entitlement.source,
    reviewAt: reviewAtMs === null ? null : Timestamp.fromMillis(reviewAtMs),
    updatedAt: Timestamp.fromMillis(nowMs),
  });
  if (!profile.exists) return;
  const parsed = planIdSchema.safeParse(profile.get('planId'));
  const current: PlanId = parsed.success ? parsed.data : 'free';
  const currentSource: unknown = profile.get('planSource');
  if (current === entitlement.planId && currentSource === entitlement.source) return;
  tx.update(profileRef, { planId: entitlement.planId, planSource: entitlement.source });
  if (current !== entitlement.planId) {
    logger.info('billing.plan_changed', {
      uid,
      from: current,
      to: entitlement.planId,
      source: entitlement.source,
    });
  }
}

const TERMINAL = new Set(['canceled', 'incomplete_expired']);

/**
 * Transição que o ciclo de vida da Stripe não faz na mesma assinatura: sair de
 * um estado terminal ou voltar para `incomplete`. Chega só como evento fora de
 * ordem, inclusive com `created` igual ou maior, e é descartada.
 */
function regresses(previous: StripeState, snapshot: SubscriptionSnapshot): boolean {
  if (TERMINAL.has(previous.status)) return !TERMINAL.has(snapshot.status);
  return snapshot.status === 'incomplete' && previous.status !== 'incomplete';
}

export function inForce(state: StripeState | undefined): boolean {
  return state !== undefined && !TERMINAL.has(state.status);
}

/** Assinatura que impede um checkout novo: em vigor e já paga alguma vez. */
export function blocksNewCheckout(state: StripeState | undefined): boolean {
  return inForce(state) && state?.status !== 'incomplete';
}

/**
 * Lê, altera e regrava a conta numa transação, recalculando o plano efetivo.
 * `mutate` devolve a conta nova (ou lança para abortar sem gravar); `alsoWrite`
 * grava junto, na mesma transação (ex.: a auditoria da concessão manual).
 */
export async function updateAccount(
  db: Firestore,
  uid: string,
  now: Date,
  mutate: (account: BillingAccount) => BillingAccount,
  alsoWrite?: (tx: Transaction) => void,
): Promise<Entitlement> {
  return db.runTransaction(async (tx) => {
    const next = mutate(await readBillingAccountInTransaction(tx, db, uid));
    await writeAccount(tx, db, uid, next, now.getTime());
    alsoWrite?.(tx);
    return resolveEntitlement(next, now.getTime());
  });
}

export interface SyncSubscriptionInput {
  uid: string;
  snapshot: SubscriptionSnapshot;
  /** `created` do evento da Stripe, em segundos: ordena os eventos e data a falha. */
  eventCreated: number;
  /** Relógio atual, que dá o plano efetivo (o evento pode chegar atrasado). */
  now?: Date;
}

/**
 * Aplica o estado da assinatura (#10). Evento mais antigo que o último
 * aplicado é ignorado (`stale`): a Stripe não garante ordem. Na mesma
 * assinatura, a regressão do ciclo de vida também (`regresses`), porque o
 * `created` tem resolução de segundos. Assinatura
 * encerrada que não é a vigente também (`superseded`). A falha de pagamento
 * guarda o instante do primeiro `past_due` (o `created` do evento), que conta
 * a carência; o pagamento em dia limpa.
 */
export async function syncSubscription(
  db: Firestore,
  { uid, snapshot, eventCreated, now = new Date() }: SyncSubscriptionInput,
): Promise<'applied' | 'stale' | 'superseded'> {
  return db.runTransaction(async (tx) => {
    const account = await readBillingAccountInTransaction(tx, db, uid);
    if ((account.lastEventCreated ?? -Infinity) > eventCreated) return 'stale';
    const previous = account.stripe;
    if (previous?.subscriptionId === snapshot.subscriptionId && regresses(previous, snapshot)) {
      return 'stale';
    }
    if (
      previous &&
      previous.subscriptionId !== snapshot.subscriptionId &&
      inForce(previous) &&
      TERMINAL.has(snapshot.status)
    ) {
      return 'superseded';
    }
    const failing = snapshot.status === 'past_due' || snapshot.status === 'unpaid';
    const samePrevious =
      previous?.subscriptionId === snapshot.subscriptionId ? previous : undefined;
    const { customerId, ...state } = snapshot;
    const stripe: StripeState = {
      subscriptionId: state.subscriptionId,
      status: state.status,
      planId: state.planId,
      interval: state.interval,
      currentPeriodStartMs: state.currentPeriodStartMs,
      currentPeriodEndMs: state.currentPeriodEndMs,
      cancelAtPeriodEnd: state.cancelAtPeriodEnd,
      pastDueSinceMs: failing ? (samePrevious?.pastDueSinceMs ?? eventCreated * 1000) : null,
    };
    const scheduled = account.scheduledChange;
    const applied =
      scheduled && scheduled.planId === stripe.planId && scheduled.interval === stripe.interval;
    const next: BillingAccount = {
      ...account,
      ...(customerId ? { stripeCustomerId: customerId } : {}),
      stripe,
      lastEventCreated: eventCreated,
      // A renovação com o preço agendado conclui a troca.
      ...(applied || TERMINAL.has(stripe.status) ? { scheduledChange: null } : {}),
    };
    await writeAccount(tx, db, uid, next, now.getTime());
    return 'applied';
  });
}

/** Falha de pagamento que passou da carência de 7 dias (bloco 5). */
function graceExpired(state: StripeState | undefined, nowMs: number): state is StripeState {
  return (
    state !== undefined &&
    (state.status === 'past_due' || state.status === 'unpaid') &&
    state.pastDueSinceMs !== null &&
    state.pastDueSinceMs + GRACE_PERIOD_MS <= nowMs
  );
}

/** Franquia do mês vigente do ciclo anual (idempotente pelo id do pacote). */
async function creditAnnualMonth(
  db: Firestore,
  uid: string,
  account: BillingAccount,
  now: Date,
): Promise<void> {
  if (!annualCycleInForce(account, resolveEntitlement(account, now.getTime()))) return;
  const cycle = account.annualCycle;
  const monthStartMs = currentAnnualMonth(cycle, now.getTime());
  if (monthStartMs === null) return;
  await creditPlanMonth(db, {
    uid,
    subscriptionId: cycle.subscriptionId,
    planId: cycle.planId,
    monthStartMs,
    reference: { gatewayEventId: cycle.eventId, gatewayObjectId: cycle.invoiceId },
    now,
  });
}

/** Conta com a assinatura cancelada na hora, antes do evento da Stripe confirmar. */
export function canceledLocally(account: BillingAccount): BillingAccount {
  if (!account.stripe) return account;
  return {
    ...account,
    stripe: { ...account.stripe, status: 'canceled', cancelAtPeriodEnd: false },
    scheduledChange: null,
  };
}

export interface ReviewDeps {
  db: Firestore;
  gateway: StripeGateway;
  /** Contas lidas por página (padrão 100). */
  batchSize?: number;
}

/**
 * Revisa as contas cujo plano pode ter mudado com o tempo (fim da carência,
 * do período cancelado ou da concessão manual) ou que começam um mês do
 * ciclo anual, que recebe a franquia do mês: `reviewAt <= now`. No fim da
 * carência, cancela a assinatura na Stripe antes de rebaixar; se a Stripe
 * falhar, nada é gravado naquela conta (a próxima rodada tenta de novo) e as
 * outras seguem. Devolve quantas contas foram revisadas. O
 * `customer.subscription.deleted` que vem depois confirma o estado.
 */
export async function reviewDueAccounts(
  { db, gateway, batchSize = 100 }: ReviewDeps,
  now: Date,
): Promise<number> {
  const query = db
    .collection('billingAccounts')
    .where('reviewAt', '<=', Timestamp.fromDate(now))
    .orderBy('reviewAt')
    .limit(batchSize);
  let reviewed = 0;
  let last: QueryDocumentSnapshot | null = null;
  for (;;) {
    const page: QuerySnapshot = await (last === null ? query : query.startAfter(last)).get();
    for (const doc of page.docs) {
      if (await reviewAccount(db, gateway, doc, now)) reviewed += 1;
    }
    if (page.size < batchSize) return reviewed;
    last = page.docs[page.docs.length - 1] ?? null;
    if (last === null) return reviewed;
  }
}

/** Revisa uma conta; falha fica no log e a conta, para a próxima rodada. */
async function reviewAccount(
  db: Firestore,
  gateway: StripeGateway,
  doc: QueryDocumentSnapshot,
  now: Date,
): Promise<boolean> {
  try {
    const before = doc.data() as BillingAccount;
    const stripe = before.stripe;
    const canceledId = graceExpired(stripe, now.getTime()) ? stripe.subscriptionId : null;
    if (canceledId !== null) {
      await gateway.cancelSubscriptionNow(canceledId);
      logger.info('billing.grace_expired', { uid: doc.id });
    }
    // O mês do anual entra antes de o `reviewAt` avançar: se a concessão
    // falhar, a conta continua vencida e a próxima rodada tenta de novo
    // (idempotente pelo id do pacote).
    await creditAnnualMonth(db, doc.id, before, now);
    await db.runTransaction(async (tx) => {
      const current = await readBillingAccountInTransaction(tx, db, doc.id);
      const next =
        canceledId !== null && current.stripe?.subscriptionId === canceledId
          ? canceledLocally(current)
          : current;
      await writeAccount(tx, db, doc.id, next, now.getTime());
    });
    return true;
  } catch (error) {
    logger.error('billing.review_failed', { uid: doc.id, ...errorLogFields(error) });
    return false;
  }
}

/**
 * Exclusão da conta (#10): cancela na hora, na Stripe, a assinatura em vigor,
 * sem reembolso automático (pedido de reembolso segue a política do CDC pelo
 * suporte). Idempotente: sem assinatura em vigor, não chama a Stripe.
 */
export async function cancelSubscriptionOnDeletion(
  { db, gateway }: ReviewDeps,
  uid: string,
  now: Date,
): Promise<void> {
  const account = ((await billingAccountRef(db, uid).get()).data() ?? {}) as BillingAccount;
  const stripe = account.stripe;
  if (!stripe || !inForce(stripe)) return;
  await gateway.cancelSubscriptionNow(stripe.subscriptionId);
  await updateAccount(db, uid, now, (current) =>
    current.stripe?.subscriptionId === stripe.subscriptionId
      ? canceledLocally(current)
      : { ...current, scheduledChange: null },
  );
  logger.info('billing.subscription_canceled_on_deletion', { uid });
}

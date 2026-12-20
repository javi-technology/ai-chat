import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { expireDueLots } from '../billing/expiration';
import { ledgerEntryRef } from '../billing/ledger';
import { errorLogFields } from '../error-log';
import { planIdSchema, type PlanId } from '@ai-chat/shared';
import { annualMonthStarts, nextAnnualMonth, reviewedThrough, type AnnualCycle } from './annual';
import type { StripeGateway } from './gateway';
import { creditPlanMonth, planMonthLotId } from './plan-allowance';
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
  /** Ciclo anual pago: a revisão sob demanda concede a franquia de cada mês dele. */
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
 * Ciclo anual que ainda pode conceder mês: o da assinatura vigente, em vigor
 * na Stripe. Se o mês é concedido, decide `annualMonthEligible`.
 */
function annualCycleOpen(
  account: BillingAccount,
): account is BillingAccount & { annualCycle: AnnualCycle } {
  const cycle = account.annualCycle;
  return (
    !!cycle && account.stripe?.subscriptionId === cycle.subscriptionId && inForce(account.stripe)
  );
}

/**
 * O mês do anual é concedido se a assinatura dele dava o plano no início do
 * mês. A concessão manual vigente naquele instante tem a franquia própria
 * (mês civil); a dada depois do início do mês não conta.
 */
function annualMonthEligible(account: BillingAccount, cycle: AnnualCycle, startMs: number) {
  if (account.stripe?.subscriptionId !== cycle.subscriptionId) return false;
  const grant = account.manualGrant;
  const atStart =
    grant && grant.grantedAtMs > startMs ? { ...account, manualGrant: null } : account;
  return resolveEntitlement(atStart, startMs).source === 'stripe';
}

/** Próxima revisão sob demanda da conta; `null` sem revisão. */
function nextReviewAt(account: BillingAccount, entitlement: Entitlement): number | null {
  return earliest(
    earliest(
      entitlement.reviewAtMs,
      // Próximo mês do anual ainda não revisado, mesmo que já tenha começado.
      annualCycleOpen(account)
        ? nextAnnualMonth(account.annualCycle, reviewedThrough(account.annualCycle))
        : null,
    ),
    // Mesmo com concessão manual vigente, a assinatura em falha precisa ser
    // cancelada na Stripe no fim da carência.
    graceEndOf(account.stripe),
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
  const reviewAtMs = nextReviewAt(account, entitlement);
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
}

/** Instante da próxima revisão gravado na conta; `null` sem revisão. */
function reviewAtOf(account: BillingAccount & { reviewAt?: unknown }): number | null {
  return account.reviewAt instanceof Timestamp ? account.reviewAt.toMillis() : null;
}

/**
 * Concede, em ordem, os meses do ciclo anual já iniciados e ainda não
 * revisados (#111): cada um com o relógio do início dele (validade de 3 meses,
 * vencimentos e teto de 2× como se tivesse entrado na hora), e no fim a baixa
 * dos pacotes vencidos no relógio real. Idempotente pelo id do
 * pacote (`allowance-<assinatura>-<mês>`): requisições concorrentes não
 * duplicam. Só depois de todos entrarem a conta avança o `reviewedThroughMs`;
 * se um falhar, a próxima requisição tenta de novo.
 */
export async function creditDueAnnualMonths(db: Firestore, uid: string, now: Date): Promise<void> {
  const [accountDoc, profile] = await Promise.all([
    billingAccountRef(db, uid).get(),
    db.doc(`users/${uid}`).get(),
  ]);
  const account = (accountDoc.data() ?? {}) as BillingAccount;
  const cycle = account.annualCycle;
  // Conta excluída (sem perfil): a carteira já foi fechada e não renasce.
  if (!cycle || !profile.exists) return;
  const nowMs = now.getTime();
  const due = annualMonthStarts(cycle).filter(
    (start) => start > reviewedThrough(cycle) && start <= nowMs,
  );
  const last = due.at(-1);
  if (last === undefined) return;
  for (const start of due) {
    if (!annualMonthEligible(account, cycle, start)) continue;
    // Mês já lançado por outra requisição: não abre a transação da carteira.
    const lotId = planMonthLotId(cycle.subscriptionId, start);
    if ((await ledgerEntryRef(db, uid, `allowance-${lotId}`, 'allowance').get()).exists) continue;
    await creditPlanMonth(db, {
      uid,
      subscriptionId: cycle.subscriptionId,
      planId: cycle.planId,
      monthStartMs: start,
      reference: { gatewayEventId: cycle.eventId, gatewayObjectId: cycle.invoiceId },
      // Relógio do início do mês: vencimentos, validade e teto de 2× como se
      // o mês tivesse entrado na hora (o `createdAt` do ledger segue real).
      now: new Date(start),
    });
  }
  // O que venceu entre o último mês concedido e a volta do usuário sai agora.
  await expireDueLots(db, uid, now);
  const fresh = ((await billingAccountRef(db, uid).get()).data() ?? {}) as BillingAccount;
  if (fresh.annualCycle && reviewedThrough(fresh.annualCycle) >= last) return;
  await db.runTransaction(async (tx) => {
    const current = await readBillingAccountInTransaction(tx, db, uid);
    const stored = current.annualCycle;
    if (
      !stored ||
      stored.subscriptionId !== cycle.subscriptionId ||
      stored.periodStartMs !== cycle.periodStartMs ||
      reviewedThrough(stored) >= last
    ) {
      return;
    }
    const next = { ...current, annualCycle: { ...stored, reviewedThroughMs: last } };
    await writeAccount(tx, db, uid, next, nowMs);
  });
}

/**
 * Revisão sob demanda da conta (#111), nas requisições do usuário: substitui
 * a antiga revisão agendada. Só age com a revisão vencida (`reviewAt <= now`):
 * fim da carência de 7 dias (cancela na Stripe e rebaixa), do período
 * cancelado ou da concessão manual (rebaixa) e meses do ciclo anual
 * (`creditDueAnnualMonths`). Se a Stripe falhar, rebaixa mesmo assim e a
 * assinatura segue `past_due`, para a próxima requisição tentar cancelar de
 * novo. Falha na concessão do mês do anual fica no log e não barra a
 * requisição. Devolve o plano efetivo quando revisou; `null` sem revisão.
 * `clock` pode ser o relógio do app, lido só se houver revisão agendada.
 */
export async function reviewAccount(
  { db, gateway }: ReviewDeps,
  uid: string,
  clock: Date | (() => Date),
): Promise<Entitlement | null> {
  const before = (await billingAccountRef(db, uid).get()).data() as
    (BillingAccount & { reviewAt?: unknown }) | undefined;
  const reviewAtMs = before === undefined ? null : reviewAtOf(before);
  if (before === undefined || reviewAtMs === null) return null;
  const now = typeof clock === 'function' ? clock() : clock;
  const nowMs = now.getTime();
  if (reviewAtMs > nowMs) return null;
  const stripe = before.stripe;
  let canceledId: string | null = null;
  if (graceExpired(stripe, nowMs)) {
    try {
      await gateway.cancelSubscriptionNow(stripe.subscriptionId);
      canceledId = stripe.subscriptionId;
      logger.info('billing.grace_expired', { uid });
    } catch (error) {
      logger.error('billing.review_failed', { uid, ...errorLogFields(error) });
    }
  }
  const entitlement = await writePlanIfChanged(db, uid, before, canceledId, nowMs);
  try {
    await creditDueAnnualMonths(db, uid, now);
  } catch (error) {
    logger.error('billing.review_failed', { uid, ...errorLogFields(error) });
  }
  return entitlement;
}

/**
 * Regrava plano e revisão da conta, salvo quando já estão certos: só o mês
 * do anual venceu, e `creditDueAnnualMonths` grava a conta. Sem a transação à
 * toa, requisições concorrentes do mesmo usuário não disputam a conta.
 */
async function writePlanIfChanged(
  db: Firestore,
  uid: string,
  before: BillingAccount & { reviewAt?: unknown; planId?: unknown; planSource?: unknown },
  canceledId: string | null,
  nowMs: number,
): Promise<Entitlement> {
  const expected = resolveEntitlement(before, nowMs);
  if (canceledId === null && !graceExpired(before.stripe, nowMs)) {
    const profile = await db.doc(`users/${uid}`).get();
    const profileSynced =
      !profile.exists ||
      (profile.get('planId') === expected.planId && profile.get('planSource') === expected.source);
    if (
      before.planId === expected.planId &&
      before.planSource === expected.source &&
      reviewAtOf(before) === nextReviewAt(before, expected) &&
      profileSynced
    ) {
      return expected;
    }
  }
  return db.runTransaction(async (tx) => {
    const current = await readBillingAccountInTransaction(tx, db, uid);
    const next =
      canceledId !== null && current.stripe?.subscriptionId === canceledId
        ? canceledLocally(current)
        : current;
    await writeAccount(tx, db, uid, next, nowMs);
    return resolveEntitlement(next, nowMs);
  });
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

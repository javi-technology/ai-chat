import { Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { PlanAccumulation } from '@ai-chat/shared';
import { writeWallet, readWalletInTransaction, walletLots, withLots, type Wallet } from './wallet';
import { applyExpirations } from './expiration';
import { LEGACY_LOT_ID, addMonths, creditLot, type FranchiseLot } from './lots';
import { nextSaoPauloDayStart } from './period';
import { brlCentsToMicropoints, nanoUsdToMicropoints } from './conversion';
import { readCurrentConversionRate, readTopUpRateInTransaction } from './conversion-rate';
import { createLedgerEntry, ledgerEntryRef, type PaymentReference } from './ledger';

export async function readWallet(db: Firestore, uid: string): Promise<Wallet> {
  return db.runTransaction((tx) => readWalletInTransaction(tx, db, uid), { readOnly: true });
}

export interface AllowanceInput {
  uid: string;
  /** `AAAA-MM-DD` (diária, America/Sao_Paulo) ou id do ciclo mensal. */
  periodId: string;
  /** Franquia do plano em US$ de inferência (nano-USD). */
  allowanceNanoUsd: number;
  /**
   * Acúmulo do plano atual (#91): validade do pacote e teto. `null` (ou
   * ausente) é franquia sem acúmulo, que vence no fim do dia (Free).
   */
  accumulation?: PlanAccumulation | null;
  now?: Date;
  /** Fatura e evento da Stripe que pagaram o ciclo (#10). */
  reference?: PaymentReference;
  /**
   * Início da validade do pacote que acumula (padrão: `now`). O mês do anual
   * concedido sob demanda (#111) conta os 3 meses do início daquele mês.
   */
  lotStartMs?: number;
}

/**
 * Validade do saldo `legacy` (carteira anterior à #91) na primeira concessão:
 * no plano que acumula, a de um pacote concedido agora; sem acúmulo, o fim do
 * dia se a franquia do dia já foi dada (o saldo é dela) ou agora (sobra de
 * outro dia, que vence como venceria antes da #91).
 */
function datedLegacy(
  lots: FranchiseLot[],
  accumulation: PlanAccumulation | null,
  periodCredited: boolean,
  now: Date,
): FranchiseLot[] {
  return lots.flatMap((lot) => {
    if (lot.id !== LEGACY_LOT_ID || lot.expiresAtMs !== null || lot.micropoints <= 0) return [lot];
    if (accumulation !== null) {
      return [
        {
          ...lot,
          kind: 'monthly',
          expiresAtMs: addMonths(now.getTime(), accumulation.validityMonths),
        },
      ];
    }
    return [
      {
        ...lot,
        kind: 'daily',
        expiresAtMs: periodCredited ? nextSaoPauloDayStart(now.getTime()) : now.getTime(),
      },
    ];
  });
}

/**
 * Lançamento `allowance` do período (id `allowance-<period>_allowance`),
 * idempotente por período (#91). Na mesma transação: dá validade ao saldo
 * `legacy`, dá baixa nos pacotes vencidos (`applyExpirations`) e concede o
 * pacote novo (`creditLot`): no plano que acumula, vale 3 meses e respeita o
 * teto; sem acúmulo, vence no fim do dia. Saldo negativo é perdoado na
 * concessão (bloco 2).
 */
export async function creditAllowance(db: Firestore, input: AllowanceInput): Promise<void> {
  const { uid, periodId, allowanceNanoUsd } = input;
  const accumulation = input.accumulation ?? null;
  const now = input.now ?? new Date();
  const requestId = `allowance-${periodId}`;
  await db.runTransaction(async (tx) => {
    const read = await readWalletInTransaction(tx, db, uid);
    const existing = await tx.get(ledgerEntryRef(db, uid, requestId, 'allowance'));
    const rate = await readCurrentConversionRate(tx, db);

    const lots = walletLots(read);
    const dated = datedLegacy(lots, accumulation, existing.exists, now);
    const normalized = dated.some((lot, i) => lot !== lots[i]);
    let wallet = normalized ? withLots(read, dated) : read;
    wallet = applyExpirations(tx, db, uid, wallet, now) ?? wallet;

    let changed = wallet !== read;
    if (!existing.exists) {
      const expiresAtMs =
        accumulation === null
          ? nextSaoPauloDayStart(now.getTime())
          : addMonths(input.lotStartMs ?? now.getTime(), accumulation.validityMonths);
      const lot = {
        id: periodId,
        kind: accumulation === null ? ('daily' as const) : ('monthly' as const),
        expiresAtMs,
      };
      const granted = creditLot({
        lots: walletLots(wallet),
        allowance: nanoUsdToMicropoints(allowanceNanoUsd, rate.pointsPerUsd),
        accumulation,
        lot,
      });
      const amount = granted.credit + granted.forgiven;
      // Lançamento sempre gravado, mesmo zerado pelo teto: fecha o período
      // (sem crédito tardio depois de um gasto no mesmo mês) e deixa o
      // bloqueio pelo teto auditável, sem mudar a soma do ledger.
      createLedgerEntry(tx, db, {
        uid,
        type: 'allowance',
        source: 'plan',
        requestId,
        ...(input.reference ?? {}),
        ...(granted.credit > 0
          ? { lotId: periodId, lotExpiresAt: Timestamp.fromMillis(expiresAtMs) }
          : {}),
        amountMicropoints: amount,
        franchiseMicropoints: amount,
        topupMicropoints: 0,
        costNanoUsd: null,
        ...rate,
        model: null,
        tokensIn: null,
        tokensOut: null,
      });
      if (amount > 0) {
        // A concessão encerra a cota do Free: a marca da cota (aviso na tela)
        // sai; o saldo da cota fica como está.
        const unmarked = { ...wallet };
        delete unmarked.freeQuotaPeriodId;
        wallet = withLots(unmarked, granted.lots);
        changed = true;
      }
    }
    if (changed) writeWallet(tx, db, uid, wallet);
  });
}

/**
 * Carteira com a recarga somada. A recarga tem prioridade sobre a cota do
 * Free (bloco 2): a marca da cota (`freeQuotaPeriodId`, aviso na tela) sai;
 * o saldo da cota fica como está.
 */
function withTopUp(wallet: Wallet, micropoints: number): Wallet {
  const unmarked = { ...wallet };
  delete unmarked.freeQuotaPeriodId;
  return { ...unmarked, topupMicropoints: wallet.topupMicropoints + micropoints };
}

export interface TopUpInput {
  uid: string;
  /** Id do evento do gateway; torna o crédito idempotente. */
  eventId: string;
  micropoints: number;
  /** Pagamento na Stripe ou concessão manual (#10). */
  source?: 'stripe' | 'manual';
  reference?: PaymentReference;
  /**
   * Gravação extra na mesma transação, só quando a recarga é lançada agora
   * (não no reenvio): a auditoria da concessão manual (#10).
   */
  alsoWrite?: (tx: Transaction) => void;
}

/** Lançamento `top_up`: não expira e é consumido depois da franquia. */
export async function creditTopUp(db: Firestore, input: TopUpInput): Promise<void> {
  const { uid, eventId, micropoints, source, reference, alsoWrite } = input;
  if (!Number.isSafeInteger(micropoints) || micropoints <= 0) {
    throw new RangeError('Recarga precisa ser inteiro positivo de micropontos.');
  }
  await db.runTransaction(async (tx) => {
    const wallet = await readWalletInTransaction(tx, db, uid);
    const existing = await tx.get(ledgerEntryRef(db, uid, eventId, 'top_up'));
    const rate = await readCurrentConversionRate(tx, db);
    if (existing.exists) return;

    createLedgerEntry(tx, db, {
      uid,
      type: 'top_up',
      requestId: eventId,
      ...(source ? { source } : {}),
      ...(reference ?? {}),
      amountMicropoints: micropoints,
      franchiseMicropoints: 0,
      topupMicropoints: micropoints,
      costNanoUsd: null,
      ...rate,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    writeWallet(tx, db, uid, withTopUp(wallet, micropoints));
    alsoWrite?.(tx);
  });
}

export interface StripeTopUpInput {
  uid: string;
  /** Sessão de checkout paga: id do lançamento (`topup-<sessão>_top_up`). */
  sessionId: string;
  amountBrlCents: number;
  /** Versão do fator gravada no checkout (o preço que o usuário viu). */
  conversionRateId: string;
  reference: PaymentReference;
}

/**
 * Recarga paga pela Stripe (#10): converte o valor pago pelo `pointsPerBrl`
 * da versão do checkout (`brlCentsToMicropoints`) e lança o `top_up` com id
 * `topup-<sessão>`, idempotente (cartão e Pix confirmados por eventos
 * diferentes creditam uma vez). Sem fator válido, falha fechado sem lançar.
 */
export async function creditStripeTopUp(db: Firestore, input: StripeTopUpInput): Promise<void> {
  const { uid, sessionId, amountBrlCents, conversionRateId, reference } = input;
  const requestId = `topup-${sessionId}`;
  await db.runTransaction(async (tx) => {
    const wallet = await readWalletInTransaction(tx, db, uid);
    const existing = await tx.get(ledgerEntryRef(db, uid, requestId, 'top_up'));
    const rate = await readTopUpRateInTransaction(tx, db, conversionRateId);
    if (existing.exists) return;
    const micropoints = brlCentsToMicropoints(amountBrlCents, rate.pointsPerBrl);

    createLedgerEntry(tx, db, {
      uid,
      type: 'top_up',
      requestId,
      source: 'stripe',
      ...reference,
      amountMicropoints: micropoints,
      franchiseMicropoints: 0,
      topupMicropoints: micropoints,
      costNanoUsd: null,
      conversionRateId: rate.conversionRateId,
      pointsPerUsd: rate.pointsPerUsd,
      pointsPerBrl: rate.pointsPerBrl,
      amountBrlCents,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    writeWallet(tx, db, uid, withTopUp(wallet, micropoints));
  });
}

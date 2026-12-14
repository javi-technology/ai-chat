import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { writeWallet, readWalletInTransaction, freeQuotaBalance, type Wallet } from './wallet';
import { nanoUsdToMicropoints } from './conversion';
import { createLedgerEntry, type LedgerEntry } from './ledger';
import { readReservationInTransaction, reservationRef } from './reservation';

export interface SettlementInput {
  uid: string;
  requestId: string;
  /** Custo real em nano-USD (`usage.cost` ou `total_cost`). Nunca suposto. */
  costNanoUsd: number;
  /** Modelo efetivamente servido (campo `model` do stream). */
  model: string;
  /** Tokens nativos cobrados pelo provedor; `null` se a fonte não trouxe. */
  tokensIn: number | null;
  tokensOut: number | null;
  /** `completion_tokens_details.reasoning_tokens`; ausente ou `null` sem dado. */
  reasoningTokens?: number | null;
  finishReason: string | null;
  /** Algum texto (não raciocínio) chegou ao usuário. */
  deliveredText: boolean;
  /**
   * Estorno integral pedido pelo chamador (conversão de imagem que falhou,
   * #85): o custo real fica no ledger e volta inteiro ao usuário.
   */
  refund?: boolean;
}

/** Raciocínio consumiu todo o `max_tokens` e nenhum texto foi entregue. */
function isEmptyResponse({ finishReason, deliveredText }: SettlementInput): boolean {
  return finishReason === 'length' && !deliveredText;
}

/** Negativo sem `-0` (o Firestore guardaria -0). */
function negate(value: number): number {
  return value === 0 ? 0 : -value;
}

/**
 * Divide o débito. Reserva de modelo do Free gasta primeiro a cota do Free
 * (expira no dia); depois franquia e recarga. O excesso negativa a cota
 * (modelo do Free) ou a franquia. Reserva de outro modelo nunca toca a cota.
 */
function splitDebit(wallet: Wallet, micropoints: number, freeQuotaAllowed: boolean) {
  const fromQuota = freeQuotaAllowed
    ? Math.min(micropoints, Math.max(freeQuotaBalance(wallet), 0))
    : 0;
  const fromAllowance = Math.min(micropoints - fromQuota, Math.max(wallet.franchiseMicropoints, 0));
  const fromTopUp = Math.min(
    micropoints - fromQuota - fromAllowance,
    Math.max(wallet.topupMicropoints, 0),
  );
  const excess = micropoints - fromQuota - fromAllowance - fromTopUp;
  return freeQuotaAllowed
    ? { quota: fromQuota + excess, allowance: fromAllowance, topUp: fromTopUp }
    : { quota: 0, allowance: fromAllowance + excess, topUp: fromTopUp };
}

/** Parte da cota no lançamento: o campo só aparece quando mexeu nela. */
function quotaPart(value: number): { freeQuotaMicropoints?: number } {
  return value === 0 ? {} : { freeQuotaMicropoints: value };
}

/**
 * Acerta a reserva pelo custo real, em transação: lançamento `usage`,
 * débito do real (franquia antes da recarga), liberação da reserva e, se a
 * resposta veio vazia, `refund` integral. Idempotente por `requestId`.
 */
export async function settle(db: Firestore, input: SettlementInput): Promise<void> {
  const { uid, requestId, costNanoUsd } = input;
  if (!Number.isSafeInteger(costNanoUsd) || costNanoUsd < 0) {
    throw new RangeError('Custo real precisa ser inteiro não negativo de nano-USD.');
  }
  await db.runTransaction(async (tx) => {
    const wallet = await readWalletInTransaction(tx, db, uid);
    const reservation = await readReservationInTransaction(tx, db, uid, requestId);
    if (!reservation) {
      throw new Error('Reserva não encontrada para o acerto.');
    }
    if (reservation.status !== 'open' && reservation.status !== 'pending_cost') {
      return;
    }

    // Parte absorvida pelo produto (política do sistema, #57): o ledger guarda
    // o custo real e a parte absorvida; o usuário paga só o resto, com piso zero.
    const absorbed = Math.min(reservation.absorbedNanoUsd ?? 0, costNanoUsd);
    const micropoints = nanoUsdToMicropoints(costNanoUsd - absorbed, reservation.pointsPerUsd);
    const debit = splitDebit(wallet, micropoints, reservation.freeQuotaAllowed === true);
    const base: Omit<
      LedgerEntry,
      'type' | 'amountMicropoints' | 'franchiseMicropoints' | 'topupMicropoints'
    > = {
      uid,
      requestId,
      costNanoUsd,
      conversionRateId: reservation.conversionRateId,
      pointsPerUsd: reservation.pointsPerUsd,
      model: input.model,
      tokensIn: input.tokensIn,
      tokensOut: input.tokensOut,
      reasoningTokens: input.reasoningTokens ?? null,
      ...(absorbed > 0 ? { absorbedNanoUsd: absorbed } : {}),
    };
    createLedgerEntry(tx, db, {
      ...base,
      type: 'usage',
      amountMicropoints: negate(micropoints),
      franchiseMicropoints: negate(debit.allowance),
      topupMicropoints: negate(debit.topUp),
      ...quotaPart(negate(debit.quota)),
    });

    const shouldRefund = input.refund === true || isEmptyResponse(input);
    if (shouldRefund) {
      createLedgerEntry(tx, db, {
        ...base,
        type: 'refund',
        amountMicropoints: micropoints,
        franchiseMicropoints: debit.allowance,
        topupMicropoints: debit.topUp,
        ...quotaPart(debit.quota),
      });
    }

    if (micropoints > reservation.heldMicropoints) {
      logger.warn('billing.cost_above_reservation', { requestId });
    }

    writeWallet(tx, db, uid, {
      ...wallet,
      franchiseMicropoints: wallet.franchiseMicropoints - (shouldRefund ? 0 : debit.allowance),
      topupMicropoints: wallet.topupMicropoints - (shouldRefund ? 0 : debit.topUp),
      ...(debit.quota === 0 || shouldRefund
        ? {}
        : { freeQuotaMicropoints: freeQuotaBalance(wallet) - debit.quota }),
      heldMicropoints: wallet.heldMicropoints - reservation.heldMicropoints,
    });
    tx.update(reservationRef(db, uid, requestId), {
      status: 'settled',
      costNanoUsd,
      model: input.model,
      settledAt: FieldValue.serverTimestamp(),
    });
  });
}

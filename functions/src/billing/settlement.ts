import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { writeWallet, readWalletInTransaction, type Wallet } from './wallet';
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
  finishReason: string | null;
  /** Algum texto (não raciocínio) chegou ao usuário. */
  deliveredText: boolean;
}

/** Raciocínio consumiu todo o `max_tokens` e nenhum texto foi entregue. */
function isEmptyResponse({ finishReason, deliveredText }: SettlementInput): boolean {
  return finishReason === 'length' && !deliveredText;
}

/** Negativo sem `-0` (o Firestore guardaria -0). */
function negate(value: number): number {
  return value === 0 ? 0 : -value;
}

/** Divide o débito: franquia primeiro, depois recarga; o que sobrar negativa a franquia. */
function splitDebit(wallet: Wallet, micropoints: number) {
  const fromAllowance = Math.min(micropoints, Math.max(wallet.franchiseMicropoints, 0));
  const fromTopUp = Math.min(micropoints - fromAllowance, Math.max(wallet.topupMicropoints, 0));
  const excess = micropoints - fromAllowance - fromTopUp;
  return { allowance: fromAllowance + excess, topUp: fromTopUp };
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

    const micropoints = nanoUsdToMicropoints(costNanoUsd, reservation.pointsPerUsd);
    const debit = splitDebit(wallet, micropoints);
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
    };
    createLedgerEntry(tx, db, {
      ...base,
      type: 'usage',
      amountMicropoints: negate(micropoints),
      franchiseMicropoints: negate(debit.allowance),
      topupMicropoints: negate(debit.topUp),
    });

    const shouldRefund = isEmptyResponse(input);
    if (shouldRefund) {
      createLedgerEntry(tx, db, {
        ...base,
        type: 'refund',
        amountMicropoints: micropoints,
        franchiseMicropoints: debit.allowance,
        topupMicropoints: debit.topUp,
      });
    }

    if (micropoints > reservation.heldMicropoints) {
      logger.warn('billing.cost_above_reservation', { requestId });
    }

    writeWallet(tx, db, uid, {
      ...wallet,
      franchiseMicropoints: wallet.franchiseMicropoints - (shouldRefund ? 0 : debit.allowance),
      topupMicropoints: wallet.topupMicropoints - (shouldRefund ? 0 : debit.topUp),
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

import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import {
  writeWallet,
  readWalletInTransaction,
  freeQuotaBalance,
  isFreeAllowanceLot,
  walletLots,
  withLots,
  type Wallet,
} from './wallet';
import { applyExpirations } from './expiration';
import { addDeficit, debitLots, type FranchiseLot } from './lots';
import { nanoUsdToMicropoints } from './conversion';
import { createLedgerEntry, type LedgerEntry } from './ledger';
import { addSpend } from '../spend/counter';
import { isServedBy } from '../openrouter/served-model';
import {
  readReservationInTransaction,
  reservationRef,
  reservedAt,
  type Reservation,
} from './reservation';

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
   * Estorno integral do consumo: a imagem gerada não foi entregue (bloqueio do
   * provedor, resposta sem imagem ou falha ao gravar, #126).
   */
  refund?: boolean;
  /** Instante do acerto, para o vencimento dos pacotes (#91). */
  now?: Date;
}

/**
 * Estorno integral: o raciocínio consumiu todo o `max_tokens` e nenhum texto
 * foi entregue, ou a imagem gerada não chegou ao usuário (#126).
 */
function isEmptyResponse({ finishReason, deliveredText, refund }: SettlementInput): boolean {
  return refund === true || (finishReason === 'length' && !deliveredText);
}

/** Negativo sem `-0` (o Firestore guardaria -0). */
function negate(value: number): number {
  return value === 0 ? 0 : -value;
}

/**
 * Divide o débito (#91). Reserva de modelo do Free gasta primeiro a cota do
 * Free (expira no dia); depois os pacotes de franquia em FIFO (no Free, a
 * franquia do dia vence antes dos pacotes mensais que sobraram de um plano
 * pago, regra (b)) e por último a recarga. O excesso negativa a cota (modelo
 * do Free) ou a franquia. Reserva de outro modelo nunca toca a cota. Reserva
 * `paidOnly` (#132) pula a franquia grátis do Free.
 */
function splitDebit(
  wallet: Wallet,
  micropoints: number,
  {
    freeQuotaAllowed = false,
    paidOnly = false,
  }: Pick<Reservation, 'freeQuotaAllowed' | 'paidOnly'>,
) {
  const fromQuota = freeQuotaAllowed
    ? Math.min(micropoints, Math.max(freeQuotaBalance(wallet), 0))
    : 0;
  const fromLots = debitLots(
    walletLots(wallet),
    micropoints - fromQuota,
    (lot) => !paidOnly || !isFreeAllowanceLot(lot),
  );
  const fromTopUp = Math.min(
    micropoints - fromQuota - fromLots.debited,
    Math.max(wallet.topupMicropoints, 0),
  );
  const excess = micropoints - fromQuota - fromLots.debited - fromTopUp;
  const lots: FranchiseLot[] = freeQuotaAllowed ? fromLots.lots : addDeficit(fromLots.lots, excess);
  return freeQuotaAllowed
    ? { quota: fromQuota + excess, allowance: fromLots.debited, topUp: fromTopUp, lots }
    : { quota: 0, allowance: fromLots.debited + excess, topUp: fromTopUp, lots };
}

/** Teto da parte absorvida, no preço do modelo que respondeu (#131). */
function absorbedLimit(reservation: Reservation, servedModel: string): number {
  const fallback = reservation.fallbacks?.find(({ model }) => isServedBy(servedModel, model));
  return fallback?.absorbedNanoUsd ?? reservation.absorbedNanoUsd ?? 0;
}

/** Parte da cota no lançamento: o campo só aparece quando mexeu nela. */
function quotaPart(value: number): { freeQuotaMicropoints?: number } {
  return value === 0 ? {} : { freeQuotaMicropoints: value };
}

/**
 * Acerta a reserva pelo custo real, em transação: lançamento `usage`,
 * débito do real (pacotes de franquia em FIFO antes da recarga), liberação
 * da reserva, baixa da sobra de pacote vencido e, se a resposta veio vazia,
 * `refund` integral. Idempotente por `requestId`.
 */
export async function settle(db: Firestore, input: SettlementInput): Promise<void> {
  const { uid, requestId, costNanoUsd } = input;
  const now = input.now ?? new Date();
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
    const absorbed = Math.min(absorbedLimit(reservation, input.model), costNanoUsd);
    const micropoints = nanoUsdToMicropoints(costNanoUsd - absorbed, reservation.pointsPerUsd);
    const debit = splitDebit(wallet, micropoints, reservation);
    const base: Omit<
      LedgerEntry,
      'type' | 'amountMicropoints' | 'franchiseMicropoints' | 'topupMicropoints'
    > = {
      uid,
      requestId,
      // Da reserva, não do perfil: o plano pode ter mudado desde a operação.
      planId: reservation.planId ?? null,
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

    const shouldRefund = isEmptyResponse(input);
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

    const debited: Wallet = shouldRefund
      ? wallet
      : withLots(
          {
            ...wallet,
            topupMicropoints: wallet.topupMicropoints - debit.topUp,
            ...(debit.quota === 0
              ? {}
              : { freeQuotaMicropoints: freeQuotaBalance(wallet) - debit.quota }),
          },
          debit.lots,
        );
    const released: Wallet = {
      ...debited,
      heldMicropoints: wallet.heldMicropoints - reservation.heldMicropoints,
    };
    // Regra (a): com o bloqueio liberado, o pacote vencido dá baixa na sobra.
    writeWallet(tx, db, uid, applyExpirations(tx, db, uid, released, now) ?? released);
    // Gasto global (#132): o custo real inteiro, mesmo estornado ou absorvido,
    // no lugar do pior caso provisório da mensagem interrompida.
    const provisional = reservation.provisionalSpendNanoUsd ?? 0;
    addSpend(tx, db, reservedAt(reservation), costNanoUsd - provisional);
    tx.update(reservationRef(db, uid, requestId), {
      status: 'settled',
      costNanoUsd,
      model: input.model,
      settledAt: FieldValue.serverTimestamp(),
    });
  });
}

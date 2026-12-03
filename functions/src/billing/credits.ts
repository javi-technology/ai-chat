import type { Firestore } from 'firebase-admin/firestore';
import { writeWallet, readWalletInTransaction, type Wallet } from './wallet';
import { nanoUsdToMicropoints } from './conversion';
import { readCurrentConversionRate } from './conversion-rate';
import { createLedgerEntry, ledgerEntryRef } from './ledger';

export async function readWallet(db: Firestore, uid: string): Promise<Wallet> {
  return db.runTransaction((tx) => readWalletInTransaction(tx, db, uid), { readOnly: true });
}

export interface AllowanceInput {
  uid: string;
  /** `AAAA-MM-DD` (diária, America/Sao_Paulo) ou id do ciclo mensal. */
  periodId: string;
  /** Franquia do plano em US$ de inferência (nano-USD). */
  allowanceNanoUsd: number;
}

/**
 * Lançamento `allowance` do período (id `allowance-<period>_allowance`): soma
 * só o que falta para completar a franquia, então a sobra expira e o saldo
 * de franquia negativo é perdoado (bloco 2). Idempotente por período.
 */
export async function creditAllowance(db: Firestore, input: AllowanceInput): Promise<void> {
  const { uid, periodId, allowanceNanoUsd } = input;
  const requestId = `allowance-${periodId}`;
  await db.runTransaction(async (tx) => {
    const wallet = await readWalletInTransaction(tx, db, uid);
    const existing = await tx.get(ledgerEntryRef(db, uid, requestId, 'allowance'));
    const rate = await readCurrentConversionRate(tx, db);
    if (existing.exists) return;

    const allowance = nanoUsdToMicropoints(allowanceNanoUsd, rate.pointsPerUsd);
    const shortfall = allowance - wallet.franchiseMicropoints;
    if (shortfall <= 0) return;

    createLedgerEntry(tx, db, {
      uid,
      type: 'allowance',
      source: 'plan',
      requestId,
      amountMicropoints: shortfall,
      franchiseMicropoints: shortfall,
      topupMicropoints: 0,
      costNanoUsd: null,
      ...rate,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    // A renovação completa a franquia cheia do plano e encerra a cota do Free.
    // A marca da cota (aviso na tela) sai; o saldo da cota fica como está.
    writeWallet(tx, db, uid, {
      franchiseMicropoints: allowance,
      topupMicropoints: wallet.topupMicropoints,
      heldMicropoints: wallet.heldMicropoints,
      ...(wallet.freeQuotaMicropoints === undefined
        ? {}
        : { freeQuotaMicropoints: wallet.freeQuotaMicropoints }),
    });
  });
}

export interface TopUpInput {
  uid: string;
  /** Id do evento do gateway; torna o crédito idempotente. */
  eventId: string;
  micropoints: number;
}

/** Lançamento `top_up`: não expira e é consumido depois da franquia. */
export async function creditTopUp(db: Firestore, input: TopUpInput): Promise<void> {
  const { uid, eventId, micropoints } = input;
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
      amountMicropoints: micropoints,
      franchiseMicropoints: 0,
      topupMicropoints: micropoints,
      costNanoUsd: null,
      ...rate,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    writeWallet(tx, db, uid, {
      ...wallet,
      topupMicropoints: wallet.topupMicropoints + micropoints,
    });
  });
}

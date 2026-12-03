import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';

/**
 * `wallets/{uid}`: materialização do saldo e documento de serialização do
 * usuário. Toda mutação de dinheiro começa lendo a carteira na transação.
 */
export interface Wallet {
  franchiseMicropoints: number;
  topupMicropoints: number;
  heldMicropoints: number;
  /**
   * Saldo da cota diária do Free do assinante que zerou (bloco 2), separado
   * do saldo pago: só reserva de modelo do Free pode usá-lo, por construção.
   */
  freeQuotaMicropoints?: number;
  /** Dia (`AAAA-MM-DD`) da última cota concedida; só para o aviso na tela. */
  freeQuotaPeriodId?: string;
}

export function walletRef(db: Firestore, uid: string) {
  return db.doc(`wallets/${uid}`);
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

/** Carteira inexistente é saldo zero de verdade: o ledger dela está vazio. */
export async function readWalletInTransaction(
  tx: Transaction,
  db: Firestore,
  uid: string,
): Promise<Wallet> {
  const doc = await tx.get(walletRef(db, uid));
  const freeQuotaPeriodId: unknown = doc.get('freeQuotaPeriodId');
  const freeQuotaMicropoints: unknown = doc.get('freeQuotaMicropoints');
  return {
    franchiseMicropoints: numberOrZero(doc.get('franchiseMicropoints')),
    topupMicropoints: numberOrZero(doc.get('topupMicropoints')),
    heldMicropoints: numberOrZero(doc.get('heldMicropoints')),
    ...(typeof freeQuotaMicropoints === 'number' ? { freeQuotaMicropoints } : {}),
    ...(typeof freeQuotaPeriodId === 'string' ? { freeQuotaPeriodId } : {}),
  };
}

export function writeWallet(tx: Transaction, db: Firestore, uid: string, wallet: Wallet): void {
  tx.set(walletRef(db, uid), { ...wallet, updatedAt: FieldValue.serverTimestamp() });
}

/**
 * Saldo pago livre (franquia do plano + recarga − reservado). Nunca inclui a
 * cota do Free; todo o reservado conta contra ele, o que é conservador.
 */
export function availableBalance(wallet: Wallet): number {
  return wallet.franchiseMicropoints + wallet.topupMicropoints - wallet.heldMicropoints;
}

/** Saldo da cota do Free (só para modelos do Free). */
export function freeQuotaBalance(wallet: Wallet): number {
  return wallet.freeQuotaMicropoints ?? 0;
}

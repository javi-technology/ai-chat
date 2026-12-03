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
   * Dia (`AAAA-MM-DD`) da cota do Free concedida ao assinante que zerou
   * (bloco 2). Enquanto for o dia corrente, o saldo de franquia é a cota e só
   * paga modelos do Free; a renovação do plano tira a marca.
   */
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
  return {
    franchiseMicropoints: numberOrZero(doc.get('franchiseMicropoints')),
    topupMicropoints: numberOrZero(doc.get('topupMicropoints')),
    heldMicropoints: numberOrZero(doc.get('heldMicropoints')),
    ...(typeof freeQuotaPeriodId === 'string' ? { freeQuotaPeriodId } : {}),
  };
}

export function writeWallet(tx: Transaction, db: Firestore, uid: string, wallet: Wallet): void {
  tx.set(walletRef(db, uid), { ...wallet, updatedAt: FieldValue.serverTimestamp() });
}

export function availableBalance(wallet: Wallet): number {
  return wallet.franchiseMicropoints + wallet.topupMicropoints - wallet.heldMicropoints;
}

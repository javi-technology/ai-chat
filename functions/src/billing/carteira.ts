import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';

/**
 * `wallets/{uid}`: materialização do saldo e documento de serialização do
 * usuário. Toda mutação de dinheiro começa lendo a carteira na transação.
 */
export interface Carteira {
  franchiseMicropoints: number;
  topupMicropoints: number;
  heldMicropoints: number;
}

export function refCarteira(db: Firestore, uid: string) {
  return db.doc(`wallets/${uid}`);
}

function inteiro(valor: unknown): number {
  return typeof valor === 'number' ? valor : 0;
}

/** Carteira inexistente é saldo zero de verdade: o ledger dela está vazio. */
export async function lerCarteiraNaTransacao(
  tx: Transaction,
  db: Firestore,
  uid: string,
): Promise<Carteira> {
  const doc = await tx.get(refCarteira(db, uid));
  return {
    franchiseMicropoints: inteiro(doc.get('franchiseMicropoints')),
    topupMicropoints: inteiro(doc.get('topupMicropoints')),
    heldMicropoints: inteiro(doc.get('heldMicropoints')),
  };
}

export function gravarCarteira(
  tx: Transaction,
  db: Firestore,
  uid: string,
  carteira: Carteira,
): void {
  tx.set(refCarteira(db, uid), { ...carteira, updatedAt: FieldValue.serverTimestamp() });
}

export function saldoLivre(carteira: Carteira): number {
  return carteira.franchiseMicropoints + carteira.topupMicropoints - carteira.heldMicropoints;
}

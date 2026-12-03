import { FieldValue, type Firestore, type Transaction } from 'firebase-admin/firestore';

export type TipoLancamento = 'franquia' | 'recarga' | 'consumo' | 'estorno';

/**
 * Lançamento do livro-razão. Só inserção (`create()`): correção é um novo
 * lançamento de `estorno`, nunca edição. Este é o único módulo que escreve no
 * ledger.
 */
export interface Lancamento {
  uid: string;
  type: TipoLancamento;
  requestId: string;
  /** Valor com sinal, em micropontos; soma de `franchise` e `topup`. */
  amountMicropoints: number;
  /** Parte do valor que mexeu no saldo de franquia. */
  franchiseMicropoints: number;
  /** Parte do valor que mexeu no saldo de recarga. */
  topupMicropoints: number;
  /** Custo real em nano-USD; `null` quando o lançamento não vem de custo. */
  costNanoUsd: number | null;
  conversionRateId: string;
  pointsPerUsd: number;
  /** Modelo efetivamente servido (campo `model` do stream), não o pedido. */
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
}

function caminhoLancamento(uid: string, requestId: string, tipo: TipoLancamento): string {
  return `users/${uid}/ledger/${requestId}_${tipo}`;
}

export function refLancamento(db: Firestore, uid: string, requestId: string, tipo: TipoLancamento) {
  return db.doc(caminhoLancamento(uid, requestId, tipo));
}

/** Cria o lançamento no id determinístico; falha se ele já existir. */
export function criarLancamento(tx: Transaction, db: Firestore, lancamento: Lancamento): void {
  tx.create(refLancamento(db, lancamento.uid, lancamento.requestId, lancamento.type), {
    ...lancamento,
    createdAt: FieldValue.serverTimestamp(),
  });
}

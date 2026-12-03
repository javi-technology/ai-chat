import type { Firestore } from 'firebase-admin/firestore';
import { gravarCarteira, lerCarteiraNaTransacao, type Carteira } from './carteira';
import { nanoUsdParaMicropontos } from './conversao';
import { lerFatorVigente } from './fator';
import { criarLancamento, refLancamento } from './ledger';

export async function lerCarteira(db: Firestore, uid: string): Promise<Carteira> {
  return db.runTransaction((tx) => lerCarteiraNaTransacao(tx, db, uid), { readOnly: true });
}

export interface EntradaFranquia {
  uid: string;
  /** `AAAA-MM-DD` (diária, America/Sao_Paulo) ou id do ciclo mensal. */
  periodoId: string;
  /** Franquia do plano em US$ de inferência (nano-USD). */
  franquiaNanoUsd: number;
}

/**
 * Lançamento `franquia` do período (id `franquia-<periodo>_franquia`): soma
 * só o que falta para completar a franquia, então a sobra expira e o saldo
 * de franquia negativo é perdoado (bloco 2). Idempotente por período.
 */
export async function creditarFranquia(db: Firestore, entrada: EntradaFranquia): Promise<void> {
  const { uid, periodoId, franquiaNanoUsd } = entrada;
  const requestId = `franquia-${periodoId}`;
  await db.runTransaction(async (tx) => {
    const carteira = await lerCarteiraNaTransacao(tx, db, uid);
    const existente = await tx.get(refLancamento(db, uid, requestId, 'franquia'));
    const fator = await lerFatorVigente(tx, db);
    if (existente.exists) return;

    const franquia = nanoUsdParaMicropontos(franquiaNanoUsd, fator.pointsPerUsd);
    const falta = franquia - carteira.franchiseMicropoints;
    if (falta <= 0) return;

    criarLancamento(tx, db, {
      uid,
      type: 'franquia',
      requestId,
      amountMicropoints: falta,
      franchiseMicropoints: falta,
      topupMicropoints: 0,
      costNanoUsd: null,
      ...fator,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    gravarCarteira(tx, db, uid, { ...carteira, franchiseMicropoints: franquia });
  });
}

export interface EntradaRecarga {
  uid: string;
  /** Id do evento do gateway; torna o crédito idempotente. */
  eventoId: string;
  micropontos: number;
}

/** Lançamento `recarga`: não expira e é consumido depois da franquia. */
export async function creditarRecarga(db: Firestore, entrada: EntradaRecarga): Promise<void> {
  const { uid, eventoId, micropontos } = entrada;
  if (!Number.isSafeInteger(micropontos) || micropontos <= 0) {
    throw new RangeError('Recarga precisa ser inteiro positivo de micropontos.');
  }
  await db.runTransaction(async (tx) => {
    const carteira = await lerCarteiraNaTransacao(tx, db, uid);
    const existente = await tx.get(refLancamento(db, uid, eventoId, 'recarga'));
    const fator = await lerFatorVigente(tx, db);
    if (existente.exists) return;

    criarLancamento(tx, db, {
      uid,
      type: 'recarga',
      requestId: eventoId,
      amountMicropoints: micropontos,
      franchiseMicropoints: 0,
      topupMicropoints: micropontos,
      costNanoUsd: null,
      ...fator,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    gravarCarteira(tx, db, uid, {
      ...carteira,
      topupMicropoints: carteira.topupMicropoints + micropontos,
    });
  });
}

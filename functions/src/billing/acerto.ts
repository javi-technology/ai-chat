import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { gravarCarteira, lerCarteiraNaTransacao, type Carteira } from './carteira';
import { nanoUsdParaMicropontos } from './conversao';
import { criarLancamento, type Lancamento } from './ledger';
import { lerReservaNaTransacao, refReserva } from './reserva';

export interface EntradaAcerto {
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
  entregouTexto: boolean;
}

/** Raciocínio consumiu todo o `max_tokens` e nenhum texto foi entregue. */
function ehRespostaVazia({ finishReason, entregouTexto }: EntradaAcerto): boolean {
  return finishReason === 'length' && !entregouTexto;
}

/** Negativo sem `-0` (o Firestore guardaria -0). */
function negativo(valor: number): number {
  return valor === 0 ? 0 : -valor;
}

/** Divide o débito: franquia primeiro, depois recarga; o que sobrar negativa a franquia. */
function dividirDebito(carteira: Carteira, micropontos: number) {
  const daFranquia = Math.min(micropontos, Math.max(carteira.franchiseMicropoints, 0));
  const daRecarga = Math.min(micropontos - daFranquia, Math.max(carteira.topupMicropoints, 0));
  const excedente = micropontos - daFranquia - daRecarga;
  return { franquia: daFranquia + excedente, recarga: daRecarga };
}

/**
 * Acerta a reserva pelo custo real, em transação: lançamento `consumo`,
 * débito do real (franquia antes da recarga), liberação da reserva e, se a
 * resposta veio vazia, `estorno` integral. Idempotente por `requestId`.
 */
export async function acertar(db: Firestore, entrada: EntradaAcerto): Promise<void> {
  const { uid, requestId, costNanoUsd } = entrada;
  if (!Number.isSafeInteger(costNanoUsd) || costNanoUsd < 0) {
    throw new RangeError('Custo real precisa ser inteiro não negativo de nano-USD.');
  }
  await db.runTransaction(async (tx) => {
    const carteira = await lerCarteiraNaTransacao(tx, db, uid);
    const reserva = await lerReservaNaTransacao(tx, db, uid, requestId);
    if (!reserva) {
      throw new Error('Reserva não encontrada para o acerto.');
    }
    if (reserva.status !== 'aberta' && reserva.status !== 'pendente_custo') {
      return;
    }

    const micropontos = nanoUsdParaMicropontos(costNanoUsd, reserva.pointsPerUsd);
    const debito = dividirDebito(carteira, micropontos);
    const base: Omit<
      Lancamento,
      'type' | 'amountMicropoints' | 'franchiseMicropoints' | 'topupMicropoints'
    > = {
      uid,
      requestId,
      costNanoUsd,
      conversionRateId: reserva.conversionRateId,
      pointsPerUsd: reserva.pointsPerUsd,
      model: entrada.model,
      tokensIn: entrada.tokensIn,
      tokensOut: entrada.tokensOut,
    };
    criarLancamento(tx, db, {
      ...base,
      type: 'consumo',
      amountMicropoints: negativo(micropontos),
      franchiseMicropoints: negativo(debito.franquia),
      topupMicropoints: negativo(debito.recarga),
    });

    const estornar = ehRespostaVazia(entrada);
    if (estornar) {
      criarLancamento(tx, db, {
        ...base,
        type: 'estorno',
        amountMicropoints: micropontos,
        franchiseMicropoints: debito.franquia,
        topupMicropoints: debito.recarga,
      });
    }

    if (micropontos > reserva.heldMicropoints) {
      logger.warn('billing.custo_acima_da_reserva', { requestId });
    }

    gravarCarteira(tx, db, uid, {
      franchiseMicropoints: carteira.franchiseMicropoints - (estornar ? 0 : debito.franquia),
      topupMicropoints: carteira.topupMicropoints - (estornar ? 0 : debito.recarga),
      heldMicropoints: carteira.heldMicropoints - reserva.heldMicropoints,
    });
    tx.update(refReserva(db, uid, requestId), {
      status: 'acertada',
      costNanoUsd,
      model: entrada.model,
      settledAt: FieldValue.serverTimestamp(),
    });
  });
}

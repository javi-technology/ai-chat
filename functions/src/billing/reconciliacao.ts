import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type { ResultadoGeracao } from '../openrouter/geracao';
import { acertar } from './acerto';
import { gravarCarteira, lerCarteiraNaTransacao } from './carteira';
import { lerReservaNaTransacao, refReserva, type Reserva } from './reserva';

interface IdReserva {
  uid: string;
  requestId: string;
}

function reservaNaoEncontrada(): Error {
  return new Error('Reserva não encontrada.');
}

/**
 * Abort ou desconexão: o stream não trouxe `usage`. A reserva fica
 * `pendente_custo` com o `generationId` para a reconciliação acertar pelo
 * `GET /generation`; não se acerta na requisição (a CPU pode ser estrangulada).
 */
export async function marcarPendenteCusto(
  db: Firestore,
  entrada: IdReserva & { generationId: string; entregouTexto: boolean },
): Promise<void> {
  const { uid, requestId } = entrada;
  await db.runTransaction(async (tx) => {
    const reserva = await lerReservaNaTransacao(tx, db, uid, requestId);
    if (!reserva) throw reservaNaoEncontrada();
    if (reserva.status !== 'aberta') return;
    tx.update(refReserva(db, uid, requestId), {
      status: 'pendente_custo',
      generationId: entrada.generationId,
      deliveredText: entrada.entregouTexto,
    });
  });
}

/** Devolve o bloqueio de uma reserva sem custo (a chamada nem gerou nada). */
export async function liberarReserva(db: Firestore, { uid, requestId }: IdReserva): Promise<void> {
  await db.runTransaction(async (tx) => {
    const carteira = await lerCarteiraNaTransacao(tx, db, uid);
    const reserva = await lerReservaNaTransacao(tx, db, uid, requestId);
    if (!reserva) throw reservaNaoEncontrada();
    if (reserva.status !== 'aberta' && reserva.status !== 'pendente_custo') return;
    gravarCarteira(tx, db, uid, {
      ...carteira,
      heldMicropoints: carteira.heldMicropoints - reserva.heldMicropoints,
    });
    tx.update(refReserva(db, uid, requestId), {
      status: 'liberada',
      releasedAt: FieldValue.serverTimestamp(),
    });
  });
}

export interface OpcoesReconciliacao {
  agora: Date;
  consultar: (generationId: string) => Promise<ResultadoGeracao>;
  /** Tentativas sem custo antes do alerta; a reserva segue bloqueada. */
  maxTentativas: number;
}

const LOTE = 100;

async function reconciliarUma(
  db: Firestore,
  reserva: Reserva,
  generationId: string,
  { consultar, maxTentativas }: OpcoesReconciliacao,
): Promise<void> {
  const { uid, requestId } = reserva;
  const resultado = await consultar(generationId);
  if (resultado.tipo === 'custo') {
    await acertar(db, {
      uid,
      requestId,
      costNanoUsd: resultado.costNanoUsd,
      model: resultado.model,
      tokensIn: resultado.tokensIn,
      tokensOut: resultado.tokensOut,
      finishReason: resultado.finishReason,
      // Sem registro do que foi entregue, não se presume resposta vazia.
      entregouTexto: reserva.deliveredText ?? true,
    });
    return;
  }
  const tentativas = reserva.attempts + 1;
  await refReserva(db, uid, requestId).update({ attempts: FieldValue.increment(1) });
  if (tentativas >= maxTentativas) {
    logger.error('billing.reconciliacao_sem_custo', {
      requestId,
      generationId,
      attempts: tentativas,
    });
  }
}

/**
 * Executada pela `reconciliarReservas` agendada: acerta as reservas
 * `pendente_custo` pelo custo real e trata as `aberta` vencidas (instância
 * caiu no meio). Ausência de custo nunca vira cobrança zero.
 */
export async function reconciliarReservas(
  db: Firestore,
  opcoes: OpcoesReconciliacao,
): Promise<void> {
  const reservas = db.collection('reservations');
  const [pendentes, vencidas] = await Promise.all([
    reservas.where('status', '==', 'pendente_custo').limit(LOTE).get(),
    reservas
      .where('status', '==', 'aberta')
      .where('expiresAt', '<=', Timestamp.fromDate(opcoes.agora))
      .limit(LOTE)
      .get(),
  ]);

  for (const doc of [...pendentes.docs, ...vencidas.docs]) {
    const reserva = doc.data() as Reserva;
    try {
      if (reserva.generationId === null) {
        await liberarReserva(db, reserva);
      } else {
        await reconciliarUma(db, reserva, reserva.generationId, opcoes);
      }
    } catch {
      logger.error('billing.reconciliacao_falhou', { requestId: reserva.requestId });
    }
  }
}

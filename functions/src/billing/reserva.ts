import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { erroSaldoInsuficiente } from '../erros';
import { gravarCarteira, lerCarteiraNaTransacao, saldoLivre } from './carteira';
import { nanoUsdParaMicropontos } from './conversao';
import { lerFatorVigente } from './fator';

export type StatusReserva = 'aberta' | 'acertada' | 'pendente_custo' | 'liberada';

/**
 * `reservations/{uid}_{requestId}`: bloqueio temporário do pior caso. Não é
 * lançamento; o ledger só recebe o consumo real no acerto.
 */
export interface Reserva {
  uid: string;
  requestId: string;
  heldMicropoints: number;
  worstCaseNanoUsd: number;
  conversionRateId: string;
  pointsPerUsd: number;
  status: StatusReserva;
  generationId: string | null;
  /** O stream entregou texto ao usuário antes do abort (para o estorno). */
  deliveredText: boolean | null;
  attempts: number;
  expiresAt: Timestamp;
}

/** Timeout da `chatApi` (ADR 0001). */
const TIMEOUT_CHAT_MS = 900_000;
/** Margem depois do timeout antes de a reconciliação assumir a reserva. */
const MARGEM_EXPIRACAO_MS = 120_000;

export function refReserva(db: Firestore, uid: string, requestId: string) {
  return db.doc(`reservations/${uid}_${requestId}`);
}

export async function lerReservaNaTransacao(
  tx: Transaction,
  db: Firestore,
  uid: string,
  requestId: string,
): Promise<Reserva | null> {
  const doc = await tx.get(refReserva(db, uid, requestId));
  return doc.exists ? (doc.data() as Reserva) : null;
}

export interface Alternativa {
  modelId: string;
  piorCasoNanoUsd: number;
}

export interface EntradaReserva {
  uid: string;
  requestId: string;
  /** Pior caso do pedido (ver `piorCasoNanoUsd`). */
  piorCasoNanoUsd: number;
  /** Modelos liberados no plano, para sugerir os que o saldo cobre. */
  alternativas: readonly Alternativa[];
  agora: Date;
}

/**
 * Reserva o pior caso antes de chamar a OpenRouter, em transação sobre a
 * carteira. Reenvio com o mesmo `requestId` devolve a reserva existente.
 * Sem saldo livre, lança `402 SALDO_INSUFICIENTE` sem bloquear nada.
 */
export async function reservar(db: Firestore, entrada: EntradaReserva): Promise<Reserva> {
  const { uid, requestId, agora } = entrada;
  return db.runTransaction(async (tx) => {
    const carteira = await lerCarteiraNaTransacao(tx, db, uid);
    const existente = await lerReservaNaTransacao(tx, db, uid, requestId);
    const fator = await lerFatorVigente(tx, db);
    if (existente) return existente;

    const piorCaso = nanoUsdParaMicropontos(entrada.piorCasoNanoUsd, fator.pointsPerUsd);
    const livre = saldoLivre(carteira);
    if (piorCaso > livre) {
      const alternativeModels = [...entrada.alternativas]
        .map((a) => ({
          ...a,
          micropontos: nanoUsdParaMicropontos(a.piorCasoNanoUsd, fator.pointsPerUsd),
        }))
        .filter((a) => a.micropontos <= livre)
        .sort((a, b) => a.micropontos - b.micropontos)
        .map((a) => a.modelId);
      // Recarga só existe depois do gateway (#10).
      throw erroSaldoInsuficiente({ alternativeModels, topupAvailable: false });
    }

    const reserva: Reserva = {
      uid,
      requestId,
      heldMicropoints: piorCaso,
      worstCaseNanoUsd: entrada.piorCasoNanoUsd,
      ...fator,
      status: 'aberta',
      generationId: null,
      deliveredText: null,
      attempts: 0,
      expiresAt: Timestamp.fromMillis(agora.getTime() + TIMEOUT_CHAT_MS + MARGEM_EXPIRACAO_MS),
    };
    tx.create(refReserva(db, uid, requestId), {
      ...reserva,
      createdAt: FieldValue.serverTimestamp(),
    });
    gravarCarteira(tx, db, uid, {
      ...carteira,
      heldMicropoints: carteira.heldMicropoints + piorCaso,
    });
    return reserva;
  });
}

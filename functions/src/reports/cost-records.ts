import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import type { PlanId } from '@ai-chat/shared';
import { monthOf } from './month';

/**
 * Registros de custo que o ledger não tem, para o relatório mensal (#135).
 * Nenhum guarda usuário, conversa ou pedido, por isso não vencem nem saem na
 * exclusão da conta. Só existem a partir do deploy da #135: antes disso, o
 * relatório mostra "sem dado".
 */

/**
 * `classifierCosts/{dia}_{plano}`: soma do classificador. Necessária porque os
 * `safetyCalls` vencem em 35 dias (política de privacidade).
 */
export const CLASSIFIER_COSTS = 'classifierCosts';

/** `imageCosts/{id}`: um registro por imagem gerada. */
export const IMAGE_COSTS = 'imageCosts';

export interface ClassifierCostInput {
  /** Dia (`AAAA-MM-DD`) do orçamento da chamada, no fuso de Brasília. */
  day: string;
  /** `null`: chamada anterior à gravação do plano (#130). */
  planId: PlanId | null;
  /** Custo contado: o medido ou, sem ele, o pior caso reservado. */
  costNanoUsd: number;
  costKnown: boolean;
}

/** Soma a chamada na transação do acerto, que garante uma vez só. Sem leitura. */
export function addClassifierCost(
  tx: Transaction,
  db: Firestore,
  { day, planId, costNanoUsd, costKnown }: ClassifierCostInput,
): void {
  tx.set(
    db.doc(`${CLASSIFIER_COSTS}/${day}_${planId ?? 'none'}`),
    {
      day,
      month: day.slice(0, 7),
      planId,
      costNanoUsd: FieldValue.increment(costNanoUsd),
      calls: FieldValue.increment(1),
      callsWithoutCost: FieldValue.increment(costKnown ? 0 : 1),
    },
    { merge: true },
  );
}

export interface ImageCostInput {
  planId: PlanId;
  /** Custo informado pela OpenRouter; `null` sem dado. */
  costNanoUsd: number | null;
  /**
   * `product`: grátis do dia, fora do ledger. `user`: cobrada pela carteira; o
   * custo já está no `usage` e aqui é só informativo.
   */
  paidBy: 'product' | 'user';
  model: string;
  /**
   * A geração tem id: sem custo na resposta, a reconciliação ainda o lança no
   * ledger (só vale para a imagem paga).
   */
  reconcilable: boolean;
  now: Date;
}

export async function recordImageCost(
  db: Firestore,
  { now, ...record }: ImageCostInput,
): Promise<void> {
  await db.collection(IMAGE_COSTS).add({
    ...record,
    month: monthOf(now.getTime()),
    createdAt: Timestamp.fromDate(now),
  });
}

import { FieldValue, Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { planIdSchema, type PlanId } from '@ai-chat/shared';
import {
  requestAlreadyProcessedError,
  safetyDailyLimitError,
  safetyUnavailableError,
} from '../errors';
import { addClassifierCost } from '../reports/cost-records';
import type { Stage } from './classifier';
import { safetyDay } from './day';

/**
 * Orçamento da verificação de segurança (#57): custo do classificador, pago
 * pelo produto. Fica em `safetyBudget` e `safetyCalls`, separado da carteira
 * e do ledger do usuário: nada aqui debita pontos.
 */

/** Decisão do dono: teto diário interno de US$ 10 (a chave dedicada tem o mesmo limite no provedor). */
export const GLOBAL_DAILY_CAP_NANO_USD = 10_000_000_000;

/** Decisão do dono: gasto de segurança por usuário e dia (Básico → Plus, Padrão e acima → Pro). */
export const USER_DAILY_CAP_NANO_USD: Readonly<Record<PlanId, number>> = {
  free: 50_000_000,
  plus: 200_000_000,
  pro: 500_000_000,
};

/** Alertas internos do teto global, em porcentagem. */
const ALERT_THRESHOLDS = [50, 80] as const;

/** Por quanto tempo os registros de custo ficam para auditoria antes do TTL. */
const RETENTION_MS = 35 * 86_400_000;

export interface SafetyCallKey {
  uid: string;
  requestId: string;
  stage: Stage;
}

export interface SafetyReservationInput extends SafetyCallKey {
  /** Plano no momento da chamada: define o teto e fica no registro de custo (#130). */
  planId: PlanId;
  /** Pior caso da chamada: payload real mais o teto de saída, ao preço configurado. */
  worstCaseNanoUsd: number;
  /** Teto global do dia (ver `globalDailyCapNanoUsd`), nunca acima de `GLOBAL_DAILY_CAP_NANO_USD`. */
  globalCapNanoUsd: number;
  now: Date;
}

function globalRef(db: Firestore, day: string) {
  return db.doc(`safetyBudget/global_${day}`);
}

function userRef(db: Firestore, uid: string, day: string) {
  return db.doc(`safetyBudget/user_${uid}_${day}`);
}

function callRef(db: Firestore, { uid, requestId, stage }: SafetyCallKey) {
  return db.doc(`safetyCalls/${uid}_${requestId}_${stage}`);
}

class GlobalExhausted extends Error {}

/**
 * Reserva o pior caso de uma classificação antes da chamada, numa transação
 * sobre o teto do usuário e o global: chamadas simultâneas não passam dos
 * tetos. Teto do usuário cheio: `429 SAFETY_DAILY_LIMIT` até a meia-noite de
 * Brasília. Teto global cheio: `503 SAFETY_UNAVAILABLE` (falha fechada).
 * Mesmo `requestId` e etapa: `409`, sem reservar de novo.
 */
export async function reserveSafetyBudget(
  db: Firestore,
  input: SafetyReservationInput,
): Promise<void> {
  const day = safetyDay(input.now);
  const expiresAt = Timestamp.fromMillis(day.resetsAt.getTime() + RETENTION_MS);
  let alerts: number[] = [];
  try {
    await db.runTransaction(async (tx) => {
      alerts = [];
      const [globalDoc, userDoc, callDoc] = await Promise.all([
        tx.get(globalRef(db, day.key)),
        tx.get(userRef(db, input.uid, day.key)),
        tx.get(callRef(db, input)),
      ]);
      if (callDoc.exists) throw requestAlreadyProcessedError();
      const userUsed = (userDoc.get('usedNanoUsd') as number | undefined) ?? 0;
      if (userUsed + input.worstCaseNanoUsd > USER_DAILY_CAP_NANO_USD[input.planId]) {
        throw safetyDailyLimitError(day.secondsUntilReset);
      }
      const globalUsed = (globalDoc.get('usedNanoUsd') as number | undefined) ?? 0;
      const globalAfter = globalUsed + input.worstCaseNanoUsd;
      const globalCap = Math.min(input.globalCapNanoUsd, GLOBAL_DAILY_CAP_NANO_USD);
      if (globalAfter > globalCap) throw new GlobalExhausted();

      const globalUpdate: Record<string, unknown> = {
        day: day.key,
        usedNanoUsd: globalAfter,
        expiresAt,
      };
      for (const threshold of ALERT_THRESHOLDS) {
        const crossed = globalAfter * 100 >= globalCap * threshold;
        if (crossed && globalDoc.get(`alerted${String(threshold)}`) !== true) {
          globalUpdate[`alerted${String(threshold)}`] = true;
          alerts.push(threshold);
        }
      }
      tx.set(globalRef(db, day.key), globalUpdate, { merge: true });
      tx.set(
        userRef(db, input.uid, day.key),
        { uid: input.uid, day: day.key, usedNanoUsd: userUsed + input.worstCaseNanoUsd, expiresAt },
        { merge: true },
      );
      tx.create(callRef(db, input), {
        uid: input.uid,
        requestId: input.requestId,
        stage: input.stage,
        planId: input.planId,
        day: day.key,
        reservedNanoUsd: input.worstCaseNanoUsd,
        status: 'reserved',
        costNanoUsd: null,
        costKnown: null,
        createdAt: FieldValue.serverTimestamp(),
        expiresAt,
      });
    });
  } catch (error) {
    if (!(error instanceof GlobalExhausted)) throw error;
    logger.error('safety.global_budget_exhausted', { day: day.key });
    throw safetyUnavailableError();
  }
  for (const thresholdPercent of alerts) {
    logger.warn('safety.global_budget_alert', { day: day.key, thresholdPercent });
  }
}

export interface SafetySettlementInput extends SafetyCallKey {
  /** Custo medido; `null` sem dado (timeout, erro, `usage` sem custo). */
  costNanoUsd: number | null;
}

/**
 * Acerta a reserva pelo custo real. Sem custo conhecido, o pior caso
 * reservado fica como gasto (nunca zero). Acerto repetido não ajusta de novo.
 * Soma também no total por dia e plano do relatório mensal (#135).
 */
export async function settleSafetyBudget(
  db: Firestore,
  input: SafetySettlementInput,
): Promise<void> {
  await db.runTransaction(async (tx) => {
    const call = await tx.get(callRef(db, input));
    if (!call.exists || call.get('status') !== 'reserved') return;
    const day = call.get('day') as string;
    const reserved = call.get('reservedNanoUsd') as number;
    const known = input.costNanoUsd !== null;
    const delta = known ? (input.costNanoUsd ?? 0) - reserved : 0;
    if (delta !== 0) {
      tx.update(globalRef(db, day), { usedNanoUsd: FieldValue.increment(delta) });
      tx.update(userRef(db, input.uid, day), { usedNanoUsd: FieldValue.increment(delta) });
    }
    tx.update(callRef(db, input), {
      status: 'settled',
      costNanoUsd: known ? input.costNanoUsd : reserved,
      costKnown: known,
    });
    const planId = planIdSchema.safeParse(call.get('planId'));
    addClassifierCost(tx, db, {
      day,
      planId: planId.success ? planId.data : null,
      costNanoUsd: reserved + delta,
      costKnown: known,
    });
  });
}

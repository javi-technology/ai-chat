import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';
import type { PlanId, ServicePause } from '@ai-chat/shared';
import { errorLogFields } from '../error-log';
import { servicePausedError } from '../errors';
import { safetyDay } from '../safety/day';
import { spendExpiresAt, spendRef, spendRefs } from './counter';

const NANO_USD_PER_USD = 1_000_000_000;

const DEFAULT_ALERT_PERCENTS = [50, 80, 100];

const spendLimitsSchema = z
  .object({
    /** Para o plano Free, com a imagem grátis; texto e imagem pagos seguem. */
    level1Usd: z.number().positive(),
    /** Param todos os planos. */
    level2Usd: z.number().positive(),
    /** Avisos no log, em porcentagem de cada nível. */
    alertPercents: z.array(z.number().int().positive().max(100)).default(DEFAULT_ALERT_PERCENTS),
  })
  .refine(({ level1Usd, level2Usd }) => level1Usd <= level2Usd, { path: ['level1Usd'] });

export type SpendLimits = z.infer<typeof spendLimitsSchema>;

/**
 * Decisões do dono (#132): em US$ 10 por dia para só o plano Free, e em US$ 30
 * param todos, com avisos em 50%, 80% e 100% de cada nível.
 */
export const DEFAULT_SPEND_LIMITS: SpendLimits = {
  level1Usd: 10,
  level2Usd: 30,
  alertPercents: DEFAULT_ALERT_PERCENTS,
};

/**
 * Lê `config/spendLimits` (opcional, criado na operação): muda os valores sem
 * deploy. Ausente ou inválido, valem os do código, nunca "sem limite".
 */
export async function readSpendLimits(db: Firestore): Promise<SpendLimits> {
  const doc = await db.doc('config/spendLimits').get();
  if (!doc.exists) return DEFAULT_SPEND_LIMITS;
  const parsed = spendLimitsSchema.safeParse(doc.data());
  if (parsed.success) return parsed.data;
  logger.warn('spend.config_default', { reason: 'invalid' });
  return DEFAULT_SPEND_LIMITS;
}

interface SpendAlert {
  level: 1 | 2;
  thresholdPercent: number;
}

const alertKey = ({ level, thresholdPercent }: SpendAlert) =>
  `level${String(level)}_${String(thresholdPercent)}`;

/** Avisos cujo valor o gasto já alcançou. */
function reachedAlerts(spent: number, limits: SpendLimits): SpendAlert[] {
  return ([1, 2] as const).flatMap((level) => {
    const cap = (level === 1 ? limits.level1Usd : limits.level2Usd) * NANO_USD_PER_USD;
    return limits.alertPercents
      .filter((percent) => spent * 100 >= cap * percent)
      .map((thresholdPercent) => ({ level, thresholdPercent }));
  });
}

/**
 * Registra em `globalSpend/{dia}_alerts` e loga cada aviso uma vez por dia. A
 * transação decide quem avisa entre leituras simultâneas.
 */
async function raiseAlerts(db: Firestore, now: Date, reached: SpendAlert[]): Promise<void> {
  const day = safetyDay(now).key;
  const ref = spendRef(db, day, 'alerts');
  const raised = await db.runTransaction(async (tx) => {
    const fired = ((await tx.get(ref)).get('fired') as string[] | undefined) ?? [];
    const pending = reached.filter((alert) => !fired.includes(alertKey(alert)));
    if (pending.length > 0) {
      const all = [...fired, ...pending.map(alertKey)];
      tx.set(ref, { day, fired: all, expiresAt: spendExpiresAt(now) });
    }
    return pending;
  });
  for (const alert of raised) {
    const log = alert.thresholdPercent >= 100 ? logger.error : logger.warn;
    log('spend.limit_alert', { day, ...alert });
  }
}

/**
 * Pausa em vigor para o plano, pelo gasto do dia de Brasília; `null` sem
 * pausa. Os avisos de 50%, 80% e 100% saem daqui, na primeira leitura
 * (catálogo ou envio) depois de o gasto alcançar cada um.
 */
export async function readServicePause(
  db: Firestore,
  { planId, now }: { planId: PlanId; now: Date },
): Promise<ServicePause | null> {
  const day = safetyDay(now);
  const [limits, [alerts, ...parts]] = await Promise.all([
    readSpendLimits(db),
    db.getAll(spendRef(db, day.key, 'alerts'), ...spendRefs(db, day.key)),
  ]);
  const spent = parts.reduce(
    (sum, part) => sum + ((part.get('spentNanoUsd') as number | undefined) ?? 0),
    0,
  );

  const fired = (alerts?.get('fired') as string[] | undefined) ?? [];
  const reached = reachedAlerts(spent, limits);
  if (reached.some((alert) => !fired.includes(alertKey(alert)))) {
    // Aviso é secundário: falhar nele não derruba o envio nem o corte.
    await raiseAlerts(db, now, reached).catch((error: unknown) => {
      logger.error('spend.alert_not_recorded', errorLogFields(error));
    });
  }

  const resumesAt = day.resetsAt.toISOString();
  if (spent >= limits.level2Usd * NANO_USD_PER_USD) return { scope: 'all', resumesAt };
  if (planId === 'free' && spent >= limits.level1Usd * NANO_USD_PER_USD) {
    return { scope: 'free', resumesAt };
  }
  return null;
}

/**
 * Recusa o envio com a pausa em vigor (`429 SERVICE_PAUSED`). Chamada antes de
 * franquia, cota, classificador e reserva: não há o que devolver ao usuário.
 *
 * Mensagens já em andamento terminam, e as que passaram por aqui ao mesmo
 * tempo só entram no contador no acerto. Por isso o gasto do dia pode passar
 * um pouco do limite.
 */
export async function requireServiceOpen(
  db: Firestore,
  { planId, now }: { planId: PlanId; now: Date },
): Promise<void> {
  const pause = await readServicePause(db, { planId, now });
  if (pause !== null) throw servicePausedError(pause, safetyDay(now).secondsUntilReset);
}

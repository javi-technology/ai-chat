import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';

const PLAN_IDS = ['free', 'plus', 'pro'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

const limit = z.number().int().positive();
const messageLimitsSchema = z.object({ perMinute: limit, perHour: limit.nullable() });

const rateLimitsSchema = z.object({
  messages: z.object({
    free: messageLimitsSchema,
    plus: messageLimitsSchema,
    pro: messageLimitsSchema,
  }),
  messagesPerIpPerMinute: limit,
  profileCreationPerIp: z.object({ perHour: limit, perDay: limit }),
});

export type RateLimits = z.infer<typeof rateLimitsSchema>;

/**
 * Padrão do código: valores decididos no bloco 6 (opção B de
 * `docs/opcoes-bloco-6-abuso-e-limites.md`). `config/rateLimits` substitui
 * tudo sem deploy. `perHour: null` = sem limite por hora no plano.
 */
export const DEFAULT_RATE_LIMITS: RateLimits = {
  messages: {
    free: { perMinute: 10, perHour: 100 },
    plus: { perMinute: 20, perHour: null },
    pro: { perMinute: 30, perHour: null },
  },
  messagesPerIpPerMinute: 120,
  profileCreationPerIp: { perHour: 5, perDay: 20 },
};

/**
 * Lê `config/rateLimits` (criado na operação). Ausente ou inválido, usa o
 * padrão do código com aviso no log: rate limit não é dado financeiro, e
 * derrubar o chat por falta de configuração seria pior.
 */
export async function readRateLimits(db: Firestore): Promise<RateLimits> {
  const doc = await db.doc('config/rateLimits').get();
  if (!doc.exists) {
    logger.warn('rate_limit.config_default', { reason: 'missing' });
    return DEFAULT_RATE_LIMITS;
  }
  const parsed = rateLimitsSchema.safeParse(doc.data());
  if (!parsed.success) {
    logger.warn('rate_limit.config_default', { reason: 'invalid' });
    return DEFAULT_RATE_LIMITS;
  }
  return parsed.data;
}

function isPlanId(value: unknown): value is PlanId {
  return PLAN_IDS.includes(value as PlanId);
}

/** Plano do perfil (`planId`); `free` quando ausente, até existir gateway (#10). */
export function planIdOf(profile: DocumentSnapshot, uid: string): PlanId {
  const planId: unknown = profile.get('planId');
  if (planId === undefined || isPlanId(planId)) return planId ?? 'free';
  logger.warn('rate_limit.unknown_plan', { uid });
  return 'free';
}

/** Plano em `users/{uid}.planId`. */
export async function readPlanId(db: Firestore, uid: string): Promise<PlanId> {
  return planIdOf(await db.doc(`users/${uid}`).get(), uid);
}

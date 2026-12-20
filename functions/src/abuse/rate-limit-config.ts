import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';
import { planIdSchema, type PlanId } from '@ai-chat/shared';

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
  /** Nova senha e reenvio da verificação (`/auth/*`); padrão se ausente. */
  authEmail: z
    .object({ perEmailPerHour: limit, perIpPerHour: limit })
    .default({ perEmailPerHour: 3, perIpPerHour: 10 }),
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
  authEmail: { perEmailPerHour: 3, perIpPerHour: 10 },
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

/** Plano do perfil (`planId`); `free` quando ausente, até existir gateway (#10). */
export function planIdOf(profile: DocumentSnapshot, uid: string): PlanId {
  const planId: unknown = profile.get('planId');
  if (planId === undefined) return 'free';
  const parsed = planIdSchema.safeParse(planId);
  if (parsed.success) return parsed.data;
  logger.warn('rate_limit.unknown_plan', { uid });
  return 'free';
}

/** Plano em `users/{uid}.planId`. */
export async function readPlanId(db: Firestore, uid: string): Promise<PlanId> {
  return planIdOf(await db.doc(`users/${uid}`).get(), uid);
}

/** De onde vem o plano (#10): assinatura Stripe, concessão manual ou Free. */
export type PlanSource = 'stripe' | 'manual' | 'free';

/**
 * Plano e origem (`users/{uid}.planSource`, gravado pelo billing da #10).
 * Plano pago sem origem (dado na operação antes do gateway) conta como
 * concessão manual, que segue a franquia por mês civil.
 */
export async function readPlanAssignment(
  db: Firestore,
  uid: string,
): Promise<{ planId: PlanId; source: PlanSource }> {
  const profile = await db.doc(`users/${uid}`).get();
  const planId = planIdOf(profile, uid);
  const stored: unknown = profile.get('planSource');
  if (planId === 'free') return { planId, source: 'free' };
  return { planId, source: stored === 'stripe' ? 'stripe' : 'manual' };
}

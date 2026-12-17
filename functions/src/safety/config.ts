import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';
import { safetyUnavailableError } from '../errors';
import { GLOBAL_DAILY_CAP_NANO_USD } from './budget';

const NANO_USD_PER_USD = 1_000_000_000;

/**
 * `config/safety`, criado na operação (sem seed no código): preço do
 * classificador (nano-USD por milhão de tokens) e o limite diário que a
 * operação configurou na chave dedicada da OpenRouter. Todo envio o exige antes
 * de reservar (#104): só depois de gerar se sabe se a saída precisa do
 * classificador.
 */
const safetyConfigSchema = z.object({
  promptNanoUsdPerMTokens: z.number().int().positive(),
  completionNanoUsdPerMTokens: z.number().int().positive(),
  providerKeyDailyLimitUsd: z
    .number()
    .positive()
    .max(GLOBAL_DAILY_CAP_NANO_USD / NANO_USD_PER_USD),
});

export type SafetyConfig = z.infer<typeof safetyConfigSchema>;

/** Ausente ou inválido: log próprio (só nomes de campo) e `503`, falha fechada. */
export async function readSafetyConfig(db: Firestore, requestId: string): Promise<SafetyConfig> {
  const snapshot = await db.doc('config/safety').get();
  if (!snapshot.exists) {
    logger.error('safety.config_missing', { requestId });
    throw safetyUnavailableError();
  }
  const parsed = safetyConfigSchema.safeParse(snapshot.data());
  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join('.'));
    logger.error('safety.config_invalid', { requestId, fields });
    throw safetyUnavailableError();
  }
  return parsed.data;
}

/**
 * Teto global do dia: o menor entre o do código e o limite que a operação
 * configurou na chave dedicada. Os alertas de 50% e 80% são sobre ele.
 */
export function globalDailyCapNanoUsd(config: SafetyConfig): number {
  return Math.min(
    GLOBAL_DAILY_CAP_NANO_USD,
    Math.round(config.providerKeyDailyLimitUsd * NANO_USD_PER_USD),
  );
}

/** Pior caso de uma classificação: tokens do payload real mais o teto de saída. */
export function classificationWorstCaseNanoUsd(
  config: SafetyConfig,
  payloadTokens: number,
  maxOutputTokens: number,
): number {
  return Math.ceil(
    (payloadTokens * config.promptNanoUsdPerMTokens +
      maxOutputTokens * config.completionNanoUsdPerMTokens) /
      1_000_000,
  );
}

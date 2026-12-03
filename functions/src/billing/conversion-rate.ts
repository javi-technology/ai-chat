import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { HttpError } from '../errors';

/** Fator pontos/USD versionado em `conversionRates/{id}`. */
export interface ConversionRate {
  conversionRateId: string;
  pointsPerUsd: number;
}

function conversionRateUnavailable(): HttpError {
  return new HttpError(
    503,
    'CONVERSION_RATE_UNAVAILABLE',
    'Fator de conversão pontos/USD indisponível.',
  );
}

/**
 * Lê o fator vigente (`config/billing.conversionRateId` →
 * `conversionRates/{id}`) dentro da transação. Sem fator válido, falha
 * fechado: nenhum valor é inventado.
 */
export async function readCurrentConversionRate(
  tx: Transaction,
  db: Firestore,
): Promise<ConversionRate> {
  const config = await tx.get(db.doc('config/billing'));
  const conversionRateId: unknown = config.get('conversionRateId');
  if (typeof conversionRateId !== 'string' || conversionRateId === '') {
    logger.error('billing.conversion_rate_not_configured');
    throw conversionRateUnavailable();
  }
  const rate = await tx.get(db.doc(`conversionRates/${conversionRateId}`));
  const pointsPerUsd: unknown = rate.get('pointsPerUsd');
  if (
    typeof pointsPerUsd !== 'number' ||
    !Number.isSafeInteger(pointsPerUsd) ||
    pointsPerUsd <= 0
  ) {
    logger.error('billing.conversion_rate_invalid', { conversionRateId });
    throw conversionRateUnavailable();
  }
  return { conversionRateId, pointsPerUsd };
}

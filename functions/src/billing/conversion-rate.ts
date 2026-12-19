import type { DocumentSnapshot, Firestore, Transaction } from 'firebase-admin/firestore';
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

/** Fator pontos/R$ da recarga (#10), na mesma versão de `conversionRates/{id}`. */
export interface TopUpRate {
  conversionRateId: string;
  pointsPerBrl: number;
  /** Fator pontos/USD da mesma versão, só para o registro; `null` sem dado. */
  pointsPerUsd: number | null;
}

function topUpRateUnavailable(): HttpError {
  return new HttpError(503, 'TOP_UP_RATE_UNAVAILABLE', 'Recarga indisponível no momento.');
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function parseTopUpRate(conversionRateId: string, rate: DocumentSnapshot): TopUpRate {
  const pointsPerBrl: unknown = rate.get('pointsPerBrl');
  if (!isPositiveInteger(pointsPerBrl)) {
    logger.error('billing.top_up_rate_invalid', { conversionRateId });
    throw topUpRateUnavailable();
  }
  const pointsPerUsd: unknown = rate.get('pointsPerUsd');
  return {
    conversionRateId,
    pointsPerBrl,
    pointsPerUsd: isPositiveInteger(pointsPerUsd) ? pointsPerUsd : null,
  };
}

/**
 * Fator da recarga numa versão dada (a gravada no checkout), dentro da
 * transação. Sem `pointsPerBrl` inteiro positivo, falha fechado: a recarga
 * não é creditada com valor inventado.
 */
export async function readTopUpRateInTransaction(
  tx: Transaction,
  db: Firestore,
  conversionRateId: string,
): Promise<TopUpRate> {
  return parseTopUpRate(
    conversionRateId,
    await tx.get(db.doc(`conversionRates/${conversionRateId}`)),
  );
}

/**
 * Fator da recarga vigente (`config/billing.conversionRateId`), lido no
 * checkout. Sem fator, a recarga é recusada antes de abrir o pagamento.
 */
export async function readCurrentTopUpRate(db: Firestore): Promise<TopUpRate> {
  const conversionRateId: unknown = (await db.doc('config/billing').get()).get('conversionRateId');
  if (typeof conversionRateId !== 'string' || conversionRateId === '') {
    logger.error('billing.conversion_rate_not_configured');
    throw topUpRateUnavailable();
  }
  return parseTopUpRate(
    conversionRateId,
    await db.doc(`conversionRates/${conversionRateId}`).get(),
  );
}

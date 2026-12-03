import type { Firestore, Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { ErroHttp } from '../erros';

/** Fator pontos/USD versionado em `conversionRates/{id}`. */
export interface Fator {
  conversionRateId: string;
  pointsPerUsd: number;
}

function fatorIndisponivel(): ErroHttp {
  return new ErroHttp(503, 'FATOR_INDISPONIVEL', 'Fator de conversão pontos/USD indisponível.');
}

/**
 * Lê o fator vigente (`config/billing.conversionRateId` →
 * `conversionRates/{id}`) dentro da transação. Sem fator válido, falha
 * fechado: nenhum valor é inventado.
 */
export async function lerFatorVigente(tx: Transaction, db: Firestore): Promise<Fator> {
  const config = await tx.get(db.doc('config/billing'));
  const conversionRateId: unknown = config.get('conversionRateId');
  if (typeof conversionRateId !== 'string' || conversionRateId === '') {
    logger.error('billing.fator_nao_configurado');
    throw fatorIndisponivel();
  }
  const fator = await tx.get(db.doc(`conversionRates/${conversionRateId}`));
  const pointsPerUsd: unknown = fator.get('pointsPerUsd');
  if (
    typeof pointsPerUsd !== 'number' ||
    !Number.isSafeInteger(pointsPerUsd) ||
    pointsPerUsd <= 0
  ) {
    logger.error('billing.fator_invalido', { conversionRateId });
    throw fatorIndisponivel();
  }
  return { conversionRateId, pointsPerUsd };
}

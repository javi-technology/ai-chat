import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { termsVersionUnavailableError } from '../errors';

/** Versões vigentes dos termos de uso e da política de privacidade. */
export interface LegalVersions {
  termsVersion: string;
  privacyVersion: string;
}

function isVersion(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

/**
 * Lê `config/legal`, criado na operação (sem seed no código). Ausente ou com
 * formato inesperado, falha fechado: nenhum aceite é gravado sem versão.
 */
export async function readLegalVersions(db: Firestore): Promise<LegalVersions> {
  const doc = await db.doc('config/legal').get();
  const termsVersion: unknown = doc.get('termsVersion');
  const privacyVersion: unknown = doc.get('privacyVersion');
  if (!isVersion(termsVersion) || !isVersion(privacyVersion)) {
    logger.warn('legal.versions_unavailable', { exists: doc.exists });
    throw termsVersionUnavailableError();
  }
  return { termsVersion, privacyVersion };
}

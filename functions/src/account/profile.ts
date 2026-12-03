import { Timestamp, type DocumentSnapshot, type Firestore } from 'firebase-admin/firestore';
import type { UserProfile } from '@ai-chat/shared';
import { planIdOf } from '../abuse/rate-limit-config';
import { accountDeletionPendingError } from '../errors';
import { accountDeletionRef } from './deletion-marker';
import { readLegalVersions } from './legal';

export function profileRef(db: Firestore, uid: string) {
  return db.doc(`users/${uid}`);
}

function toProfile(doc: DocumentSnapshot): UserProfile {
  return {
    termsVersion: doc.get('termsVersion') as string,
    privacyVersion: doc.get('privacyVersion') as string,
    termsAcceptedAt: (doc.get('termsAcceptedAt') as Timestamp).toDate().toISOString(),
    planId: planIdOf(doc, doc.id),
  };
}

export async function readProfile(db: Firestore, uid: string): Promise<UserProfile | null> {
  const doc = await profileRef(db, uid).get();
  return doc.exists ? toProfile(doc) : null;
}

export interface CreateProfileResult {
  profile: UserProfile;
  created: boolean;
}

/**
 * Cria `users/{uid}` com o aceite das versões vigentes. Se o perfil já existe,
 * devolve o que está gravado sem regravar o aceite (envio duplicado). Com
 * exclusão anterior pendente, recusa com 409 ACCOUNT_DELETION_PENDING.
 */
export async function createProfile(
  db: Firestore,
  uid: string,
  now: Date,
): Promise<CreateProfileResult> {
  const versions = await readLegalVersions(db);
  return db.runTransaction(async (tx) => {
    const ref = profileRef(db, uid);
    const [existing, deletion] = await Promise.all([
      tx.get(ref),
      tx.get(accountDeletionRef(db, uid)),
    ]);
    if (deletion.exists) throw accountDeletionPendingError();
    if (existing.exists) return { profile: toProfile(existing), created: false };
    const acceptedAt = Timestamp.fromDate(now);
    // `accountEpoch` marca o início desta conta: as rules escondem o ledger
    // de uma conta excluída antes do recadastro.
    tx.create(ref, {
      ...versions,
      termsAcceptedAt: acceptedAt,
      createdAt: acceptedAt,
      accountEpoch: acceptedAt,
    });
    return {
      profile: { ...versions, termsAcceptedAt: now.toISOString(), planId: 'free' },
      created: true,
    };
  });
}

import type { VerifiedToken } from '../auth/authenticate';

interface FakeTokenInput {
  uid: string;
  emailVerified?: boolean;
  /** Momento do login, em segundos desde a época (claim `auth_time`). */
  authTime?: number;
}

/** Token falso que `fakeVerifyIdToken` aceita; evita o emulador do Auth nos testes. */
export function fakeIdToken({
  uid,
  emailVerified = true,
  authTime = Math.floor(Date.now() / 1000),
}: FakeTokenInput): string {
  return `fake.${Buffer.from(JSON.stringify({ uid, emailVerified, authTime })).toString('base64url')}`;
}

/** Substitui `auth.verifyIdToken` nos testes: só aceita tokens de `fakeIdToken`. */
export function fakeVerifyIdToken(token: string): Promise<VerifiedToken> {
  if (!token.startsWith('fake.')) return Promise.reject(new Error('token inválido'));
  const claims = JSON.parse(Buffer.from(token.slice(5), 'base64url').toString('utf8')) as {
    uid: string;
    emailVerified: boolean;
    authTime: number;
  };
  return Promise.resolve({
    uid: claims.uid,
    email_verified: claims.emailVerified,
    auth_time: claims.authTime,
  });
}

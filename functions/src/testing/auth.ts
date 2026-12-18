import type { VerifiedToken } from '../auth/authenticate';

interface FakeTokenInput {
  uid: string;
  emailVerified?: boolean;
  /** Momento do login, em segundos desde a época (claim `auth_time`). */
  authTime?: number;
  /** Claim `phone_number` (telefone vinculado ao usuário do Auth). */
  phoneNumber?: string;
  /** Claim `email`. */
  email?: string;
  /** Claim `javiChatRole` (#10). */
  role?: string;
}

/** Token falso que `fakeVerifyIdToken` aceita; evita o emulador do Auth nos testes. */
export function fakeIdToken({
  uid,
  emailVerified = true,
  authTime = Math.floor(Date.now() / 1000),
  phoneNumber,
  email,
  role,
}: FakeTokenInput): string {
  const claims = { uid, emailVerified, authTime, phoneNumber, email, role };
  return `fake.${Buffer.from(JSON.stringify(claims)).toString('base64url')}`;
}

/** Substitui `auth.verifyIdToken` nos testes: só aceita tokens de `fakeIdToken`. */
export function fakeVerifyIdToken(token: string): Promise<VerifiedToken> {
  if (!token.startsWith('fake.')) return Promise.reject(new Error('token inválido'));
  const claims = JSON.parse(Buffer.from(token.slice(5), 'base64url').toString('utf8')) as {
    uid: string;
    emailVerified: boolean;
    authTime: number;
    phoneNumber?: string;
    email?: string;
    role?: string;
  };
  return Promise.resolve({
    uid: claims.uid,
    email_verified: claims.emailVerified,
    auth_time: claims.authTime,
    ...(claims.phoneNumber ? { phone_number: claims.phoneNumber } : {}),
    ...(claims.email ? { email: claims.email } : {}),
    ...(claims.role ? { javiChatRole: claims.role } : {}),
  });
}

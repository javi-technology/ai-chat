import type { Auth } from 'firebase-admin/auth';
import type { AppDeps } from '../app';

/** Liga a API ao Firebase Auth real (Admin SDK). */
export function adminAuthDeps(auth: Auth): Pick<AppDeps, 'verifyIdToken'> {
  return {
    verifyIdToken: (idToken) => auth.verifyIdToken(idToken, true),
  };
}

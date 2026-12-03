import { applicationDefault } from 'firebase-admin/app';
import type { Auth } from 'firebase-admin/auth';
import type { AppDeps } from '../app';
import { identityToolkitOobSender, type SendOobEmail } from './oob-email';

/** Liga a API ao Firebase Auth real (Admin SDK). */
export function adminAuthDeps(auth: Auth): Pick<AppDeps, 'verifyIdToken'> {
  return {
    verifyIdToken: (idToken) => auth.verifyIdToken(idToken, true),
  };
}

/**
 * Envio dos e-mails do Auth como administrador, com o OAuth da conta de
 * serviço de runtime (sem apiKey). No emulador do Auth, o token `owner`.
 */
export function adminOobSender(projectId: () => string): SendOobEmail {
  const emulator = process.env['FIREBASE_AUTH_EMULATOR_HOST'];
  if (emulator) {
    return identityToolkitOobSender({
      projectId,
      baseUrl: `http://${emulator}/identitytoolkit.googleapis.com`,
      accessToken: () => Promise.resolve('owner'),
    });
  }
  const credential = applicationDefault();
  return identityToolkitOobSender({
    projectId,
    baseUrl: 'https://identitytoolkit.googleapis.com',
    accessToken: async () => (await credential.getAccessToken()).access_token,
  });
}

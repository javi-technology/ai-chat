import { randomUUID } from 'node:crypto';
import { getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { logger } from 'firebase-functions';
import { HttpError } from '../errors';
import { testDb } from '../testing/firestore';
import { identityToolkitOobSender } from './oob-email';

const PROJECT_ID = 'demo-ai-chat';
// Inicializa o app do Admin SDK no emulador.
testDb();

function emulatorHost(): string {
  const host = process.env['FIREBASE_AUTH_EMULATOR_HOST'];
  if (!host) throw new Error('Rode com o emulador do Auth (`npm test -w functions`).');
  return host;
}

/** Envio real contra o emulador do Auth, com o token de administrador dele. */
function sender(fetchImpl: typeof fetch = fetch) {
  return identityToolkitOobSender({
    projectId: () => PROJECT_ID,
    baseUrl: `http://${emulatorHost()}/identitytoolkit.googleapis.com`,
    accessToken: () => Promise.resolve('owner'),
    fetch: fetchImpl,
  });
}

async function oobCodesFor(email: string): Promise<string[]> {
  const response = await fetch(
    `http://${emulatorHost()}/emulator/v1/projects/${PROJECT_ID}/oobCodes`,
  );
  const { oobCodes } = (await response.json()) as {
    oobCodes: { email: string; requestType: string }[];
  };
  return oobCodes.filter((c) => c.email === email).map((c) => c.requestType);
}

async function createUser(): Promise<string> {
  const email = `oob-${randomUUID()}@example.com`;
  const app = getApps()[0];
  if (!app) throw new Error('app do Admin SDK não inicializado');
  await getAuth(app).createUser({ email, password: 'segredo-forte-1' });
  return email;
}

async function signIn(email: string): Promise<string> {
  const response = await fetch(
    `http://${emulatorHost()}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'segredo-forte-1', returnSecureToken: true }),
    },
  );
  return ((await response.json()) as { idToken: string }).idToken;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('identityToolkitOobSender', () => {
  it('pede ao Firebase o e-mail de nova senha', async () => {
    const email = await createUser();

    await sender()({ requestType: 'PASSWORD_RESET', email });

    expect(await oobCodesFor(email)).toContain('PASSWORD_RESET');
  });

  it('pede ao Firebase o e-mail de verificação com o ID token da própria pessoa', async () => {
    const email = await createUser();
    const idToken = await signIn(email);

    await sender()({ requestType: 'VERIFY_EMAIL', idToken });

    expect(await oobCodesFor(email)).toContain('VERIFY_EMAIL');
  });

  it('não falha nem revela nada para e-mail sem conta', async () => {
    await expect(
      sender()({ requestType: 'PASSWORD_RESET', email: `ninguem-${randomUUID()}@example.com` }),
    ).resolves.toBeUndefined();
  });

  it('responde 503 EMAIL_SERVICE_UNAVAILABLE sem permissão e loga sem o e-mail', async () => {
    const error = vi.spyOn(logger, 'error');
    const denied = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(JSON.stringify({ error: { code: 403, message: 'PERMISSION_DENIED' } }), {
          status: 403,
        }),
      ),
    );

    const failure = await sender(denied)({
      requestType: 'PASSWORD_RESET',
      email: 'ana@example.com',
    }).catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(HttpError);
    expect(failure).toMatchObject({ status: 503, code: 'EMAIL_SERVICE_UNAVAILABLE' });
    expect(error).toHaveBeenCalledWith('auth.oob_email_failed', {
      requestType: 'PASSWORD_RESET',
      status: 403,
      reason: 'PERMISSION_DENIED',
    });
    expect(JSON.stringify(error.mock.calls)).not.toContain('ana@example.com');
  });
});

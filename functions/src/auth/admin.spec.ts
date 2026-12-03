import type { Auth } from 'firebase-admin/auth';
import { randomUUID } from 'node:crypto';
import { testDb } from '../testing/firestore';
import { adminAuthDeps, adminOobSender } from './admin';

describe('adminAuthDeps', () => {
  it('confere a revogação das sessões ao validar o ID token', async () => {
    const verifyIdToken = vi.fn<Auth['verifyIdToken']>(() =>
      Promise.resolve({ uid: 'ana', auth_time: 1 } as Awaited<ReturnType<Auth['verifyIdToken']>>),
    );
    const auth = { verifyIdToken } as unknown as Auth;

    await adminAuthDeps(auth).verifyIdToken('token');

    expect(verifyIdToken).toHaveBeenCalledWith('token', true);
  });
});

describe('adminOobSender', () => {
  it('lê o projeto só no envio, não ao carregar o módulo', async () => {
    testDb();
    const projectId = vi.fn(() => 'demo-ai-chat');
    const send = adminOobSender(projectId);
    expect(projectId).not.toHaveBeenCalled();

    await send({ requestType: 'PASSWORD_RESET', email: `ninguem-${randomUUID()}@example.com` });

    expect(projectId).toHaveBeenCalled();
  });
});

import type { Auth } from 'firebase-admin/auth';
import { adminAuthDeps } from './admin';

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

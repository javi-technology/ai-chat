import { authErrorMessage } from './auth-errors';

function firebaseError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

describe('authErrorMessage', () => {
  it.each([
    ['auth/invalid-credential', 'E-mail ou senha incorretos.'],
    ['auth/wrong-password', 'E-mail ou senha incorretos.'],
    ['auth/user-not-found', 'E-mail ou senha incorretos.'],
    [
      'auth/email-already-in-use',
      'Já existe uma conta com este e-mail. Entre ou recupere a senha.',
    ],
    ['auth/weak-password', 'A senha precisa ter pelo menos 6 caracteres.'],
    ['auth/invalid-email', 'E-mail inválido.'],
    ['auth/too-many-requests', 'Muitas tentativas. Aguarde um pouco e tente de novo.'],
    ['auth/network-request-failed', 'Sem conexão. Verifique a internet e tente de novo.'],
    ['auth/popup-closed-by-user', 'A confirmação foi cancelada.'],
  ])('traduz %s', (code, message) => {
    expect(authErrorMessage(firebaseError(code))).toBe(message);
  });

  it('usa mensagem genérica para erro desconhecido', () => {
    expect(authErrorMessage(new Error('x'))).toBe('Não foi possível concluir. Tente de novo.');
  });
});

const GENERIC = 'Não foi possível concluir. Tente de novo.';
const WRONG_CREDENTIALS = 'E-mail ou senha incorretos.';

const MESSAGES: Readonly<Record<string, string>> = {
  'auth/invalid-credential': WRONG_CREDENTIALS,
  'auth/wrong-password': WRONG_CREDENTIALS,
  'auth/user-not-found': WRONG_CREDENTIALS,
  'auth/email-already-in-use': 'Já existe uma conta com este e-mail. Entre ou recupere a senha.',
  'auth/weak-password': 'A senha precisa ter pelo menos 6 caracteres.',
  'auth/invalid-email': 'E-mail inválido.',
  'auth/too-many-requests': 'Muitas tentativas. Aguarde um pouco e tente de novo.',
  'auth/network-request-failed': 'Sem conexão. Verifique a internet e tente de novo.',
  'auth/popup-closed-by-user': 'A confirmação foi cancelada.',
  'auth/invalid-phone-number': 'Celular inválido. Informe DDD e número.',
  'auth/invalid-verification-code': 'Código incorreto. Confira o SMS e tente de novo.',
  'auth/code-expired': 'O código expirou. Peça um novo.',
  'auth/credential-already-in-use': 'Este celular já está ligado a outra conta.',
  'auth/provider-already-linked': 'Sua conta já tem um celular confirmado.',
  'auth/quota-exceeded': 'Não conseguimos enviar o SMS agora. Tente mais tarde.',
};

/** Mensagem em pt-BR para um erro do Firebase Auth. */
export function authErrorMessage(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return (typeof code === 'string' && MESSAGES[code]) || GENERIC;
}

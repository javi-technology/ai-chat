/**
 * Código de máquina: inteiro ou identificador curto. O resto (frase, data URL,
 * chave com hífen) vira `null`, para não levar conteúdo ao log.
 */
export function codeOrNull(value: unknown): string | number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) ? value : null;
  return typeof value === 'string' && /^[A-Za-z]\w{0,63}$/.test(value) ? value : null;
}

function codeOf(error: unknown): string | number | null {
  return codeOrNull((error as { code?: unknown } | null | undefined)?.code);
}

/**
 * Campos de log de um erro capturado: nome e código, do erro ou da causa (o
 * `fetch` põe o motivo em `cause`). Nunca a mensagem, que pode repetir
 * conteúdo do usuário (#104).
 */
export function errorLogFields(error: unknown) {
  return {
    errorName: error instanceof Error ? codeOrNull(error.name) : null,
    errorCode: codeOf(error) ?? (error instanceof Error ? codeOf(error.cause) : null),
  };
}

/**
 * Código de máquina do runtime (Node, gRPC): inteiro ou identificador curto; o
 * resto vira `null`. Só para erro lançado aqui: valor vindo da OpenRouter usa o
 * vocabulário fechado (`openrouter/error-vocabulary.ts`).
 */
function codeOrNull(value: unknown): string | number | null {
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

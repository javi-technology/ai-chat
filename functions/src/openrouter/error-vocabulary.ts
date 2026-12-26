/**
 * Vocabulário fechado do erro da OpenRouter no log (#104). Conferir só o
 * formato não basta: um valor bem formado ainda pode ser dado privado. O que
 * não está nas listas vira `other`; ausente vira `null`.
 */
const OTHER = 'other';

/**
 * Nomes de exibição (`provider_name`) dos provedores que servem os modelos do
 * catálogo e os do roteamento (`provider.ts`), conferidos em 2026-12-17 contra
 * `GET /api/v1/providers` e `/models/{id}/endpoints`. `Google` é o Vertex.
 */
const PROVIDERS = [
  'Amazon Bedrock',
  'Anthropic',
  'Azure',
  'Claude Platform on AWS',
  'DeepInfra',
  'DeepSeek',
  'Google',
  'Google AI Studio',
  'Google Vertex',
  'Groq',
  'Mistral',
  'OpenAI',
  'Together',
  'xAI',
] as const;

/**
 * `error_type` documentados em
 * https://openrouter.ai/docs/api_reference/errors-and-debugging.md#typed-error-codes
 */
const ERROR_TYPES = [
  'context_length_exceeded',
  'max_tokens_exceeded',
  'token_limit_exceeded',
  'string_too_long',
  'authentication',
  'permission_denied',
  'payment_required',
  'rate_limit_exceeded',
  'provider_overloaded',
  'provider_unavailable',
  'invalid_request',
  'invalid_prompt',
  'not_found',
  'precondition_failed',
  'payload_too_large',
  'unprocessable',
  'content_policy_violation',
  'refusal',
  'invalid_image',
  'image_too_large',
  'image_too_small',
  'unsupported_image_format',
  'image_not_found',
  'image_download_failed',
  'server',
  'timeout',
  'unmapped',
] as const;

/** Códigos em texto da mesma doc; no chat o `code` costuma ser o status HTTP. */
const ERROR_CODES = [...ERROR_TYPES, 'server_error', 'invalid_api_key'] as const;

/** Orçamento em voo da conta: `402` passageiro, com saldo (#131). */
const IN_FLIGHT_BUDGET = 'openrouter_in_flight_budget';
/**
 * `limit_source` de um limite de gasto configurado por nós na OpenRouter (#11):
 * da chave, do workspace ou do guardrail. Vem em `402` ou `403`.
 */
const SPEND_LIMIT_SOURCES = [
  'openrouter_key_limit',
  'openrouter_workspace_budget',
  'openrouter_guardrail_budget',
] as const;

/**
 * `limit_source` das recusas por gasto, conferidos em 2026-12-26 contra
 * https://openrouter.ai/docs/api_reference/limits.md
 */
const LIMIT_SOURCES = [...SPEND_LIMIT_SOURCES, 'openrouter_credits', IN_FLIGHT_BUDGET] as const;

/** Devolve sempre o item da lista, nunca o valor recebido. */
function fromList(list: readonly string[], value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') return OTHER;
  return list.find((known) => known.toLowerCase() === value.toLowerCase()) ?? OTHER;
}

/** Status HTTP (inteiro de 100 a 599); fora disso, sem dado. */
export function knownStatus(value: unknown): number | null {
  return Number.isInteger(value) && (value as number) >= 100 && (value as number) <= 599
    ? (value as number)
    : null;
}

export function knownProvider(value: unknown): string | null {
  return fromList(PROVIDERS, value);
}

export function knownErrorType(value: unknown): string | null {
  return fromList(ERROR_TYPES, value);
}

export function knownLimitSource(value: unknown): string | null {
  return fromList(LIMIT_SOURCES, value);
}

/** Orçamento em voo cheio: passageiro, não é falta de crédito (#131). */
export function isInFlightBudget(limitSource: string | null): boolean {
  return limitSource === IN_FLIGHT_BUDGET;
}

/** Limite de gasto configurado (chave, workspace ou guardrail), não moderação nem saldo. */
export function isSpendLimit(limitSource: string | null): boolean {
  return SPEND_LIMIT_SOURCES.some((source) => source === limitSource);
}

export function knownErrorCode(value: unknown): string | number | null {
  return knownStatus(value) ?? fromList(ERROR_CODES, value);
}

import { logger } from 'firebase-functions';
import { usdToNanoUsd } from '../billing/conversion';

const GENERATION_URL = 'https://openrouter.ai/api/v1/generation';

export type GenerationResult =
  | {
      kind: 'cost';
      costNanoUsd: number;
      model: string;
      tokensIn: number | null;
      tokensOut: number | null;
      finishReason: string | null;
    }
  /** Custo ainda não consolidado (ou indisponível agora). Nunca é zero. */
  | { kind: 'no_data' };

export interface GenerationOptions {
  apiKey: string;
  fetch?: typeof fetch;
}

const NO_DATA: GenerationResult = { kind: 'no_data' };

/**
 * Prazo de uma consulta ao `/generation`. Uma resposta normal leva menos de
 * 1 s; sem prazo, uma requisição pendurada segura a rodada da reconciliação
 * até o timeout da função agendada. Estourado, vale como "sem dado".
 */
export const GENERATION_TIMEOUT_MS = 10_000;

function integerOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/**
 * Custo real de uma geração (`GET /api/v1/generation`), usado quando o
 * stream não trouxe `usage` (abort, desconexão). A OpenRouter responde `404`
 * por segundos (às vezes mais de 30 s) até consolidar: isso é "sem dado".
 */
export async function fetchGenerationCost(
  generationId: string,
  { apiKey, fetch: fetchFn = fetch }: GenerationOptions,
): Promise<GenerationResult> {
  // `setTimeout` em vez de `AbortSignal.timeout`: o prazo também cobre a
  // leitura do corpo e é controlável pelos fake timers dos testes.
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, GENERATION_TIMEOUT_MS);
  try {
    return await requestGenerationCost(generationId, apiKey, fetchFn, controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

async function requestGenerationCost(
  generationId: string,
  apiKey: string,
  fetchFn: typeof fetch,
  signal: AbortSignal,
): Promise<GenerationResult> {
  let response: Response;
  try {
    response = await fetchFn(`${GENERATION_URL}?id=${encodeURIComponent(generationId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
    });
  } catch {
    // Inclui o prazo estourado (AbortError).
    logger.warn('openrouter.generation_network_error', { generationId });
    return NO_DATA;
  }

  if (response.status === 404 || response.status === 429 || response.status >= 500) {
    return NO_DATA;
  }
  if (!response.ok) {
    throw new Error(`GET /generation respondeu ${String(response.status)}.`);
  }

  let body: { data?: Record<string, unknown> };
  try {
    body = (await response.json()) as typeof body;
  } catch (error) {
    // Corpo que não é JSON é resposta inesperada: lança, como o 401. Prazo
    // estourado ou conexão caída no meio do corpo é falha de rede: sem dado.
    if (error instanceof SyntaxError) throw error;
    logger.warn('openrouter.generation_network_error', { generationId });
    return NO_DATA;
  }
  const data = body.data ?? {};
  const costNanoUsd = usdToNanoUsd(data['total_cost']);
  const model = data['model'];
  if (costNanoUsd === null || typeof model !== 'string' || model === '') {
    logger.warn('openrouter.generation_without_cost', { generationId });
    return NO_DATA;
  }
  const finishReason = data['finish_reason'];
  return {
    kind: 'cost',
    costNanoUsd,
    model,
    tokensIn: integerOrNull(data['native_tokens_prompt']),
    tokensOut: integerOrNull(data['native_tokens_completion']),
    finishReason: typeof finishReason === 'string' ? finishReason : null,
  };
}

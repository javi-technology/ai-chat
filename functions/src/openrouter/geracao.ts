import { logger } from 'firebase-functions';
import { usdParaNanoUsd } from '../billing/conversao';

const URL_GERACAO = 'https://openrouter.ai/api/v1/generation';

export type ResultadoGeracao =
  | {
      tipo: 'custo';
      costNanoUsd: number;
      model: string;
      tokensIn: number | null;
      tokensOut: number | null;
      finishReason: string | null;
    }
  /** Custo ainda não consolidado (ou indisponível agora). Nunca é zero. */
  | { tipo: 'sem_dado' };

export interface OpcoesGeracao {
  apiKey: string;
  fetch?: typeof fetch;
}

const SEM_DADO: ResultadoGeracao = { tipo: 'sem_dado' };

function inteiroOuNull(valor: unknown): number | null {
  return typeof valor === 'number' && Number.isSafeInteger(valor) && valor >= 0 ? valor : null;
}

/**
 * Custo real de uma geração (`GET /api/v1/generation`), usado quando o
 * stream não trouxe `usage` (abort, desconexão). A OpenRouter responde `404`
 * por segundos (às vezes mais de 30 s) até consolidar: isso é "sem dado".
 */
export async function consultarCustoGeracao(
  generationId: string,
  { apiKey, fetch: buscar = fetch }: OpcoesGeracao,
): Promise<ResultadoGeracao> {
  let resposta: Response;
  try {
    resposta = await buscar(`${URL_GERACAO}?id=${encodeURIComponent(generationId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
  } catch {
    logger.warn('openrouter.geracao_falha_rede', { generationId });
    return SEM_DADO;
  }

  if (resposta.status === 404 || resposta.status === 429 || resposta.status >= 500) {
    return SEM_DADO;
  }
  if (!resposta.ok) {
    throw new Error(`GET /generation respondeu ${String(resposta.status)}.`);
  }

  const corpo = (await resposta.json()) as { data?: Record<string, unknown> };
  const dados = corpo.data ?? {};
  const costNanoUsd = usdParaNanoUsd(dados['total_cost']);
  const model = dados['model'];
  if (costNanoUsd === null || typeof model !== 'string' || model === '') {
    logger.warn('openrouter.geracao_sem_custo', { generationId });
    return SEM_DADO;
  }
  const finishReason = dados['finish_reason'];
  return {
    tipo: 'custo',
    costNanoUsd,
    model,
    tokensIn: inteiroOuNull(dados['native_tokens_prompt']),
    tokensOut: inteiroOuNull(dados['native_tokens_completion']),
    finishReason: typeof finishReason === 'string' ? finishReason : null,
  };
}

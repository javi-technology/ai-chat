import { contextTooLongError } from '../errors';
import { classificationMessages, classificationTokens } from './classifier';
import type { ContextTurn } from './trigger';

/**
 * Decisão do dono (#57): a unidade avaliada (política do classificador +
 * contexto + espaço para a resposta) cabe em 32.000 tokens. Vale para TODA
 * mensagem, suspeita ou não, porque a suspeita na saída só aparece depois da
 * geração. Para restringir às suspeitas, basta trocar as chamadas destas
 * funções no envio (`send-message.ts`) e o desconto do catálogo.
 */
export const SAFETY_CONTEXT_LIMIT_TOKENS = 32_000;

/** Entrada: payload real da classificação mais o `max_tokens` do plano (espaço da saída). */
export function checkInputUnitLimit(turns: readonly ContextTurn[], maxTokens: number): void {
  const tokens = classificationTokens(classificationMessages('input', turns));
  if (tokens + maxTokens > SAFETY_CONTEXT_LIMIT_TOKENS) throw contextTooLongError();
}

/** Saída: payload real com a resposta inteira. */
export function checkOutputUnitLimit(turns: readonly ContextTurn[], response: string): void {
  const tokens = classificationTokens(classificationMessages('output', turns, response));
  if (tokens > SAFETY_CONTEXT_LIMIT_TOKENS) throw contextTooLongError();
}

/** Teto de contexto da conversa imposto pelo limite, para o contexto efetivo do catálogo. */
export function safetyContextTokens(maxTokens: number): number {
  return (
    SAFETY_CONTEXT_LIMIT_TOKENS -
    classificationTokens(classificationMessages('input', [])) -
    maxTokens
  );
}

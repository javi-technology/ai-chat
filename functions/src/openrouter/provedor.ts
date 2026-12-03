export type Faixa = 'basico' | 'padrao' | 'avancado' | 'premium';

/**
 * Provedores que param a geração quando o stream é abortado, segundo a doc
 * de streaming da OpenRouter (spike #3). Google, Google AI Studio, Amazon
 * Bedrock, Groq e Mistral seguem gerando e cobrando depois do abort.
 */
export const PROVEDORES_QUE_CANCELAM = [
  'openai',
  'anthropic',
  'deepinfra',
  'deepseek',
  'xai',
  'together',
] as const;

/** Trecho `provider` do corpo do `chat/completions`. */
export interface PreferenciaProvedor {
  order: string[];
  allow_fallbacks: boolean;
}

const FAIXAS_CARAS: readonly Faixa[] = ['avancado', 'premium'];

/**
 * Nos modelos caros (Avançado e Premium), prefere provedores que cancelam no
 * abort, mantendo o fallback: se nenhum deles servir o modelo, a OpenRouter
 * usa outro e vale "cobra o custo real".
 */
export function preferenciaDeProvedor(faixa: Faixa): PreferenciaProvedor | undefined {
  if (!FAIXAS_CARAS.includes(faixa)) return undefined;
  return { order: [...PROVEDORES_QUE_CANCELAM], allow_fallbacks: true };
}

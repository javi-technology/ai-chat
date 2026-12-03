export type Tier = 'basic' | 'standard' | 'advanced' | 'premium';

/**
 * Provedores que param a geração quando o stream é abortado, segundo a doc
 * de streaming da OpenRouter (spike #3). Google, Google AI Studio, Amazon
 * Bedrock, Groq e Mistral seguem gerando e cobrando depois do abort.
 */
export const CANCELLING_PROVIDERS = [
  'openai',
  'anthropic',
  'deepinfra',
  'deepseek',
  'xai',
  'together',
] as const;

/** Trecho `provider` do corpo do `chat/completions`. */
export interface ProviderPreference {
  order: string[];
  allow_fallbacks: boolean;
}

const EXPENSIVE_TIERS: readonly Tier[] = ['advanced', 'premium'];

/**
 * Nos modelos caros (Avançado e Premium), prefere provedores que cancelam no
 * abort, mantendo o fallback: se nenhum deles servir o modelo, a OpenRouter
 * usa outro e vale "cobra o custo real".
 */
export function providerPreference(tier: Tier): ProviderPreference | undefined {
  if (!EXPENSIVE_TIERS.includes(tier)) return undefined;
  return { order: [...CANCELLING_PROVIDERS], allow_fallbacks: true };
}

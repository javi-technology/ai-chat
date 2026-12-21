/** Modelo Gemini do Free desde a #125: o mesmo do Plus, com endpoint ZDR. */
export const FREE_GEMINI_MODEL_ID = 'gemini-3-1-flash-lite';
const FREE_GEMINI_OPENROUTER_ID = 'google/gemini-3.1-flash-lite';

/** Atualização parcial do `plans/free` (campo com caminho pontuado). */
export interface FreeGeminiUpdate {
  path: 'plans/free';
  /** Modelo Gemini atual do plano (`null` se o plano não tinha a marca). */
  from: string | null;
  fields: { 'models.gemini': string };
}

/**
 * Troca do Gemini do Free (#125): o `google/gemini-2.5-flash-lite` não tem
 * endpoint ZDR e o envio exige `zdr: true`. Só muda `models.gemini`; recusa
 * se o `models/gemini-3-1-flash-lite` não estiver pronto (ausente, com outro
 * slug, oculto ou sem imagem), para nunca deixar o Free apontando para um
 * modelo que o chat recusa. Já trocado, devolve `null`.
 */
export function freeGeminiUpdate(
  plan: Record<string, unknown> | undefined,
  model: Record<string, unknown> | undefined,
): FreeGeminiUpdate | null {
  const models = plan?.['models'];
  if (typeof models !== 'object' || models === null || Array.isArray(models)) {
    throw new Error('plans/free ausente ou sem models: nada a trocar.');
  }
  const ref = `models/${FREE_GEMINI_MODEL_ID}`;
  if (model === undefined) throw new Error(`${ref} não existe.`);
  if (model['openrouterId'] !== FREE_GEMINI_OPENROUTER_ID) {
    throw new Error(`${ref} não aponta para ${FREE_GEMINI_OPENROUTER_ID}.`);
  }
  if (model['hidden'] === true) throw new Error(`${ref} está oculto.`);
  const modalities = model['inputModalities'];
  if (!Array.isArray(modalities) || !modalities.includes('image')) {
    throw new Error(`${ref} não aceita imagem.`);
  }
  const current = (models as Record<string, unknown>)['gemini'];
  if (current === FREE_GEMINI_MODEL_ID) return null;
  return {
    path: 'plans/free',
    from: typeof current === 'string' ? current : null,
    fields: { 'models.gemini': FREE_GEMINI_MODEL_ID },
  };
}

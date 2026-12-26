import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';
import type { OpenRouterModel } from '../openrouter/models';

/** Variação de preço (alta ou queda) acima da qual a sincronização alerta (#134). */
export const DEFAULT_PRICE_ALERT_PERCENT = 20;

const catalogConfigSchema = z.object({
  priceAlertPercent: z.number().int().positive().default(DEFAULT_PRICE_ALERT_PERCENT),
});

/** Preços sincronizados da OpenRouter, todos em nano-USD. */
const PRICE_FIELDS = [
  'promptNanoUsdPerMTokens',
  'completionNanoUsdPerMTokens',
  'imageNanoUsdPerImage',
  'imageOutputNanoUsdPerMTokens',
] as const satisfies readonly (keyof OpenRouterModel)[];

export interface PriceChange {
  field: (typeof PRICE_FIELDS)[number];
  previousNanoUsd: number;
  nextNanoUsd: number;
  /** Variação com uma casa decimal; `null` quando o preço antigo era 0. */
  changePercent: number | null;
}

/**
 * Percentual do alerta em `config/catalog.priceAlertPercent` (criado na
 * operação, opcional). Inválido usa o padrão com aviso: o alerta não pode
 * impedir a atualização dos preços.
 */
export async function readPriceAlertPercent(db: Firestore): Promise<number> {
  const doc = await db.doc('config/catalog').get();
  const parsed = catalogConfigSchema.safeParse(doc.data() ?? {});
  if (!parsed.success) {
    logger.warn('catalog.config_default', { reason: 'invalid' });
    return DEFAULT_PRICE_ALERT_PERCENT;
  }
  return parsed.data.priceAlertPercent;
}

/**
 * Preços que variaram mais que `thresholdPercent` entre o documento e a
 * OpenRouter. Preço ausente de um dos lados é "sem dado", não zero: fica de
 * fora. Preço que sai de 0 passa de qualquer percentual.
 */
export function priceChangesAbove(
  data: Readonly<Record<string, unknown>>,
  model: OpenRouterModel,
  thresholdPercent: number,
): PriceChange[] {
  return PRICE_FIELDS.flatMap((field) => {
    const previous = data[field];
    const next = model[field];
    if (typeof previous !== 'number' || next === undefined) return [];
    const difference = next - previous;
    // Comparação em inteiros: exatamente o percentual não alerta.
    if (Math.abs(difference) * 100 <= previous * thresholdPercent) return [];
    return [
      {
        field,
        previousNanoUsd: previous,
        nextNanoUsd: next,
        changePercent: previous === 0 ? null : Math.round((difference / previous) * 1000) / 10,
      },
    ];
  });
}

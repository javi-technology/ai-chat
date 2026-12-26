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

type PriceField = (typeof PRICE_FIELDS)[number];

export interface PriceChange {
  field: PriceField;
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

/** Preço presente, mas fora da unidade: não entra na conta do percentual. */
export interface InvalidPrice {
  field: PriceField;
  side: 'previous' | 'next';
}

export interface PriceComparison {
  /** Preços que variaram mais que o percentual. */
  changes: PriceChange[];
  invalid: InvalidPrice[];
}

/**
 * Compara os preços do documento com os da OpenRouter. Preço ausente de um dos
 * lados é "sem dado", não zero: fica de fora; o zero explícito dos preços de
 * imagem vem de `zeroPriceFields`. Preço que sai de 0 passa de qualquer
 * percentual. Preço inválido não gera percentual: vai em `invalid`.
 */
export function comparePrices(
  data: Readonly<Record<string, unknown>>,
  model: OpenRouterModel,
  thresholdPercent: number,
): PriceComparison {
  const changes: PriceChange[] = [];
  const invalid: InvalidPrice[] = [];
  for (const field of PRICE_FIELDS) {
    const previous = priceOf(data, field);
    const next = priceOf(model, field);
    if (previous === null || next === null) continue;
    const previousValid = isNanoUsd(previous);
    const nextValid = isNanoUsd(next);
    if (!previousValid) invalid.push({ field, side: 'previous' });
    if (!nextValid) invalid.push({ field, side: 'next' });
    if (!previousValid || !nextValid) continue;
    const difference = next - previous;
    // Comparação em inteiros: exatamente o percentual não alerta.
    if (Math.abs(difference) * 100 <= previous * thresholdPercent) continue;
    changes.push({
      field,
      previousNanoUsd: previous,
      nextNanoUsd: next,
      changePercent: previous === 0 ? null : Math.round((difference / previous) * 1000) / 10,
    });
  }
  return { changes, invalid };
}

/** Preço do campo, 0 quando veio zerado à parte (`zeroPriceFields`) ou `null` sem dado. */
function priceOf(
  source: Readonly<Partial<Record<PriceField | 'zeroPriceFields', unknown>>>,
  field: PriceField,
): unknown {
  const value = source[field] ?? null;
  if (value !== null) return value;
  const zeros = source.zeroPriceFields;
  return Array.isArray(zeros) && zeros.includes(field) ? 0 : null;
}

/** Mesma unidade que o `parseItem` grava: inteiro seguro e não negativo de nano-USD. */
function isNanoUsd(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

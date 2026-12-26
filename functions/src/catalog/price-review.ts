import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';
import type { OpenRouterModel } from '../openrouter/models';

/** Alta acima deste percentual fica retida para revisão; queda só alerta (#134). */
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

/** Campo de `models/{id}` com as altas à espera de revisão, por campo de preço. */
export const PENDING_PRICES_FIELD = 'pendingPriceIncreases';

export interface PriceChange {
  field: PriceField;
  previousNanoUsd: number;
  nextNanoUsd: number;
  /** Variação com uma casa decimal; `null` quando o preço antigo era 0. */
  changePercent: number | null;
  /** `true`: alta retida, o preço anterior segue em vigor; `false`: queda aplicada. */
  held: boolean;
}

/**
 * Alta retida. A equipe aprova gravando `approved: true` na entrada; vale na
 * sincronização seguinte, até o `nextNanoUsd` aprovado.
 */
const pendingSchema = z.object({
  previousNanoUsd: z.number(),
  nextNanoUsd: z.number(),
  approved: z.unknown().optional(),
});

export interface PriceReview {
  /** Preços que não podem ser gravados nesta sincronização. */
  held: ReadonlySet<string>;
  /** Conteúdo novo de `pendingPriceIncreases`; vazio quando nada está retido. */
  pending: Record<string, unknown>;
  /** Variações a registrar no log (a pendência que se repete não entra). */
  alerts: PriceChange[];
  /** Altas aprovadas que entram agora. */
  approved: PriceField[];
}

/**
 * Percentual da revisão em `config/catalog.priceAlertPercent` (criado na
 * operação, opcional). Inválido usa o padrão com aviso: erro na configuração
 * não pode parar a sincronização nem desligar a revisão.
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
 * Confere os preços da OpenRouter contra os em vigor no documento. Alta acima
 * de `thresholdPercent` fica retida até ser aprovada; o resto entra. Preço
 * ausente de um dos lados é "sem dado", não zero: não há variação a revisar.
 * Preço que sai de 0 passa de qualquer percentual.
 */
export function reviewPrices(
  data: Readonly<Record<string, unknown>>,
  model: OpenRouterModel,
  thresholdPercent: number,
  now: Date,
): PriceReview {
  const held = new Set<string>();
  const pending: Record<string, unknown> = {};
  const alerts: PriceChange[] = [];
  const approved: PriceField[] = [];
  for (const field of PRICE_FIELDS) {
    const previousNanoUsd = data[field];
    const nextNanoUsd = model[field];
    if (typeof previousNanoUsd !== 'number' || nextNanoUsd === undefined) continue;
    const difference = nextNanoUsd - previousNanoUsd;
    // Comparação em inteiros: exatamente o percentual não passa dele.
    if (Math.abs(difference) * 100 <= previousNanoUsd * thresholdPercent) continue;
    const change = {
      previousNanoUsd,
      nextNanoUsd,
      changePercent:
        previousNanoUsd === 0 ? null : Math.round((difference / previousNanoUsd) * 1000) / 10,
    };
    if (difference < 0) {
      alerts.push({ field, ...change, held: false });
      continue;
    }
    const stored = storedPending(data, field);
    if (stored?.entry.approved === true && nextNanoUsd <= stored.entry.nextNanoUsd) {
      approved.push(field);
      continue;
    }
    held.add(field);
    if (
      stored?.entry.nextNanoUsd === nextNanoUsd &&
      stored.entry.previousNanoUsd === previousNanoUsd
    ) {
      // Mesma alta da execução anterior: mantém a data e não alerta de novo.
      pending[field] = stored.raw;
      continue;
    }
    pending[field] = { ...change, detectedAt: Timestamp.fromDate(now) };
    alerts.push({ field, ...change, held: true });
  }
  return { held, pending, alerts, approved };
}

/** Pendência já gravada do campo; fora do formato é tratada como inexistente. */
function storedPending(data: Readonly<Record<string, unknown>>, field: PriceField) {
  const all = data[PENDING_PRICES_FIELD];
  if (typeof all !== 'object' || all === null) return null;
  const raw = (all as Record<string, unknown>)[field];
  const parsed = pendingSchema.safeParse(raw);
  return parsed.success ? { raw, entry: parsed.data } : null;
}

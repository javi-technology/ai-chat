import type { DocumentSnapshot, Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { z } from 'zod';
import {
  brandSchema,
  PLAN_DEFINITIONS,
  planAccumulationSchema,
  tierSchema,
  type PlanAccumulation,
  type PlanId,
} from '@ai-chat/shared';
import { worstCaseNanoUsd, type ModelPrice } from '../billing/worst-case';
import { modelUnavailableError, planUnavailableError } from '../errors';

const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().nonnegative();

/**
 * `plans/{planId}` (bloco 3), criado na operação: os valores (`max_tokens`,
 * contexto, franquia) e os modelos do plano ficam no documento, não no código.
 * O campo antigo `tiers` é ignorado (#92). Rótulo, preços de exibição e acúmulo
 * (#91, #10) vêm de `PLAN_DEFINITIONS` quando o documento não os traz.
 */
const planSchema = z.object({
  maxTokens: positiveInt,
  contextTokens: positiveInt,
  /** Franquia do período em US$ de inferência (diária no Free, mensal nos pagos). */
  allowanceNanoUsd: nonNegativeInt,
  /**
   * Modelos do plano (#92): no máximo um por marca, pelo id do `models/{id}`.
   * É o que o seletor mostra e o que o envio aceita.
   */
  models: z
    .partialRecord(brandSchema, z.string().min(1))
    .refine((models) => Object.keys(models).length > 0),
  label: z.string().min(1).optional(),
  priceBrlCents: nonNegativeInt.optional(),
  annualPriceBrlCents: nonNegativeInt.optional(),
  accumulation: planAccumulationSchema.nullable().optional(),
  /**
   * Preços cadastrados na Stripe por intervalo (#10), criados na operação.
   * Sem o do intervalo pedido, o checkout falha fechado.
   */
  stripePriceIds: z
    .object({ month: z.string().min(1).optional(), year: z.string().min(1).optional() })
    .optional(),
});

export type Plan = Omit<
  z.infer<typeof planSchema>,
  'label' | 'priceBrlCents' | 'annualPriceBrlCents' | 'accumulation'
> & {
  label: string;
  /** Preço mensal de exibição; a cobrança usa o preço cadastrado na Stripe (#10). */
  priceBrlCents: number;
  /** Preço anual de exibição (12 meses pelo preço de 10). */
  annualPriceBrlCents: number;
  /** Validade e teto dos pacotes mensais; `null` sem acúmulo (Free). */
  accumulation: PlanAccumulation | null;
};

const priceSchema = z.object({
  promptNanoUsdPerMTokens: nonNegativeInt,
  completionNanoUsdPerMTokens: nonNegativeInt,
});

/**
 * `models/{id}` (bloco 3): criado e curado na operação; preço, contexto e
 * modalidades atualizados pela `sincronizarModelos` (#86, `catalog/sync.ts`).
 */
const modelSchema = priceSchema.extend({
  /** Slug da OpenRouter (ex.: `openai/gpt-4o-mini`); o id do documento não aceita `/`. */
  openrouterId: z.string().min(1),
  name: z.string().min(1),
  tier: tierSchema,
  contextTokens: positiveInt,
  overrides: z.array(priceSchema.extend({ minPromptTokens: nonNegativeInt })).optional(),
  hidden: z.boolean().optional(),
  /**
   * Modalidades de entrada (cópia de `architecture.input_modalities` da
   * OpenRouter), criado na operação (#83). Ausente: só texto.
   */
  inputModalities: z.array(z.string().min(1)).optional(),
  /** Preço por imagem de entrada (`pricing.image` da OpenRouter), quando o modelo cobra (#83). */
  imageNanoUsdPerImage: nonNegativeInt.optional(),
  /** Modalidades de saída (`architecture.output_modalities`, #126). Ausente: só texto. */
  outputModalities: z.array(z.string().min(1)).optional(),
  /** Preço por milhão de tokens de saída de imagem (`pricing.image_output`, #126). */
  imageOutputNanoUsdPerMTokens: nonNegativeInt.optional(),
});

export type CatalogEntry = z.infer<typeof modelSchema> & { id: string };

/** Lê o plano; ausente ou inválido, falha fechado (nenhum valor inventado). */
export async function readPlan(db: Firestore, planId: PlanId): Promise<Plan> {
  const parsed = planSchema.safeParse((await db.doc(`plans/${planId}`).get()).data());
  if (!parsed.success) {
    logger.error('catalog.plan_unavailable', { planId });
    throw planUnavailableError();
  }
  const defaults = PLAN_DEFINITIONS[planId];
  const { label, priceBrlCents, annualPriceBrlCents, accumulation, ...rest } = parsed.data;
  return {
    ...rest,
    label: label ?? defaults.label,
    priceBrlCents: priceBrlCents ?? defaults.priceBrlCents,
    annualPriceBrlCents: annualPriceBrlCents ?? defaults.annualPriceBrlCents,
    accumulation: accumulation === undefined ? defaults.accumulation : accumulation,
  };
}

function toEntry(doc: DocumentSnapshot): CatalogEntry | null {
  if (!doc.exists) return null;
  const parsed = modelSchema.safeParse(doc.data());
  if (!parsed.success) {
    logger.warn('catalog.invalid_model', { modelId: doc.id });
    return null;
  }
  return parsed.data.hidden ? null : { id: doc.id, ...parsed.data };
}

/** Lê um modelo visível; ausente, inválido ou oculto, `503 MODEL_UNAVAILABLE`. */
export async function readModel(db: Firestore, modelId: string): Promise<CatalogEntry> {
  const entry = toEntry(await db.collection('models').doc(modelId).get());
  if (!entry) throw modelUnavailableError();
  return entry;
}

/** Modelos visíveis e válidos do catálogo. */
export async function listModels(db: Firestore): Promise<CatalogEntry[]> {
  const snapshot = await db.collection('models').get();
  return snapshot.docs.map(toEntry).filter((entry) => entry !== null);
}

/** O modelo aceita imagem na entrada; sem `inputModalities`, falha fechado (só texto). */
export function acceptsImages(model: CatalogEntry): boolean {
  return model.inputModalities?.includes('image') ?? false;
}

/**
 * O modelo gera imagem (#126): saída `image` e preço de saída de imagem.
 * Sem um dos dois, falha fechado: nenhum preço é suposto.
 */
export function generatesImages(model: CatalogEntry): boolean {
  return (
    (model.outputModalities?.includes('image') ?? false) &&
    model.imageOutputNanoUsdPerMTokens !== undefined
  );
}

/** Preço do modelo no formato do cálculo de pior caso. */
export function modelPrice(model: CatalogEntry): ModelPrice {
  const { promptNanoUsdPerMTokens, completionNanoUsdPerMTokens, overrides, imageNanoUsdPerImage } =
    model;
  return {
    modelId: model.id,
    promptNanoUsdPerMTokens,
    completionNanoUsdPerMTokens,
    ...(overrides ? { overrides } : {}),
    ...(imageNanoUsdPerImage === undefined ? {} : { imageNanoUsdPerImage }),
  };
}

/** Mensagem típica do spike #3: 1.000 tokens de entrada e 500 de saída. */
const TYPICAL_MESSAGE = { inputTokens: 1000, maxTokens: 500 };

/**
 * Custo indicativo de uma mensagem típica no modelo, em nano-USD (bloco 3);
 * a interface mostra "~N pontos" pelo fator vigente.
 */
export function indicativeNanoUsd(model: CatalogEntry): number {
  return worstCaseNanoUsd({ ...TYPICAL_MESSAGE, models: [modelPrice(model)] });
}

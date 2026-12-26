// Schemas de leitura do catálogo, usados pelo app (`catalog.ts`) e pelos scripts
// de operação. Direto dos arquivos: o Node não resolve o pacote @ai-chat/shared
// sem bundle, e os dois precisam validar com o mesmo schema.
import { z } from 'zod';
import { planAccumulationSchema } from '../../../shared/src/account.ts';
import { brandSchema, tierSchema } from '../../../shared/src/catalog-keys.ts';

const positiveInt = z.number().int().positive();
const nonNegativeInt = z.number().int().nonnegative();

/**
 * `plans/{planId}` (bloco 3), criado na operação: os valores (`max_tokens`,
 * contexto, franquia) e os modelos do plano ficam no documento, não no código.
 * O campo antigo `tiers` é ignorado (#92). Rótulo, preços de exibição e acúmulo
 * (#91, #10) vêm de `PLAN_DEFINITIONS` quando o documento não os traz.
 */
export const planSchema = z.object({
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

const priceSchema = z.object({
  promptNanoUsdPerMTokens: nonNegativeInt,
  completionNanoUsdPerMTokens: nonNegativeInt,
});

/**
 * `models/{id}` (bloco 3): criado e curado na operação; preço, contexto e
 * modalidades atualizados pela `sincronizarModelos` (#86, `catalog/sync.ts`).
 */
export const modelSchema = priceSchema.extend({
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

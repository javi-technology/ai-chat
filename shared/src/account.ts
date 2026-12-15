import { z } from 'zod';

/**
 * `POST /me`: cria o perfil do ai-chat (`users/{uid}`). Exige o aceite dos
 * termos de uso e da política de privacidade; as versões aceitas vêm da
 * configuração do servidor (`config/legal`), não do cliente.
 */
export const createProfileRequestSchema = z.object({
  termsAccepted: z.literal(true),
});

export type CreateProfileRequest = z.infer<typeof createProfileRequestSchema>;

/** Planos (bloco 3). Sem gateway (#10), todo perfil é `free`. */
export const planIdSchema = z.enum(['free', 'plus', 'pro']);

export type PlanId = z.infer<typeof planIdSchema>;

/** Acúmulo dos pacotes mensais (#91): validade de cada pacote e teto do saldo. */
export const planAccumulationSchema = z.object({
  /** Validade de cada pacote mensal, em meses a partir da concessão. */
  validityMonths: z.number().int().positive(),
  /** Teto do saldo de franquia, em múltiplos da franquia mensal do plano. */
  capMultiplier: z.number().int().positive(),
});

export type PlanAccumulation = z.infer<typeof planAccumulationSchema>;

/**
 * Definição de cada plano (#91). Rótulo e preço são só dado de exibição: não
 * há cobrança antes do gateway (#10) nem tratamento de impostos. A franquia em
 * pontos é a referência; o valor cobrado do saldo segue o `allowanceNanoUsd`
 * de `plans/{planId}` pelo fator vigente. `accumulation: null` é franquia
 * sem acúmulo (o Free: a franquia do dia vence no fim do dia).
 */
export interface PlanDefinition {
  label: string;
  /** Preço mensal em centavos de real; o Free é gratuito de fato (0). */
  priceBrlCents: number;
  allowancePoints: number;
  allowancePeriod: 'day' | 'month';
  accumulation: PlanAccumulation | null;
}

const ACCUMULATES: PlanAccumulation = { validityMonths: 3, capMultiplier: 2 };

export const PLAN_DEFINITIONS: Readonly<Record<PlanId, PlanDefinition>> = {
  free: {
    label: 'Free',
    priceBrlCents: 0,
    allowancePoints: 30,
    allowancePeriod: 'day',
    accumulation: null,
  },
  plus: {
    label: 'Plus',
    priceBrlCents: 2000,
    allowancePoints: 5000,
    allowancePeriod: 'month',
    accumulation: ACCUMULATES,
  },
  pro: {
    label: 'Pro',
    priceBrlCents: 8000,
    allowancePoints: 16_000,
    allowancePeriod: 'month',
    accumulation: ACCUMULATES,
  },
};

/** Perfil do ai-chat devolvido por `GET /me` e `POST /me`. */
export const userProfileSchema = z.object({
  termsVersion: z.string().min(1),
  privacyVersion: z.string().min(1),
  /** Data do aceite, em ISO 8601 (UTC). */
  termsAcceptedAt: z.iso.datetime(),
  /** Plano atual; o Free exige telefone verificado para usar o chat (bloco 6). */
  planId: planIdSchema,
});

export type UserProfile = z.infer<typeof userProfileSchema>;

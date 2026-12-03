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

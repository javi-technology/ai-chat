import { z } from 'zod';

/** Corpo de erro da API: `code` em inglês para máquina, `message` em pt-BR para a tela. */
export const apiErrorSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});

export type ApiError = z.infer<typeof apiErrorSchema>;

/**
 * `402` quando o saldo livre não cobre o pior caso da mensagem. Traz os
 * modelos que o saldo livre cobre (do mais barato) e se há recarga, que só
 * existe depois do gateway (#10).
 */
export const insufficientBalanceErrorSchema = apiErrorSchema.extend({
  code: z.literal('INSUFFICIENT_BALANCE'),
  alternativeModels: z.array(z.string().min(1)),
  topupAvailable: z.boolean(),
  /** Só o saldo pago contava: a franquia do Free está parada (#132). */
  paidOnly: z.literal(true).optional(),
});

export type InsufficientBalanceError = z.infer<typeof insufficientBalanceErrorSchema>;

/** `429` do rate limit (bloco 6): `retryAfterSeconds` repete o `Retry-After`. */
export const rateLimitedErrorSchema = apiErrorSchema.extend({
  code: z.literal('RATE_LIMITED'),
  retryAfterSeconds: z.number().int().positive(),
});

export type RateLimitedError = z.infer<typeof rateLimitedErrorSchema>;

/**
 * `409` quando a mensagem com aquela `idempotencyKey` já foi gravada (#123):
 * o envio anterior caiu depois de gravar e antes do `start`. Nada é gravado
 * nem cobrado de novo; o cliente abre a conversa onde a mensagem já está.
 */
export const messageAlreadySentErrorSchema = apiErrorSchema.extend({
  code: z.literal('MESSAGE_ALREADY_SENT'),
  conversationId: z.string().min(1),
});

export type MessageAlreadySentError = z.infer<typeof messageAlreadySentErrorSchema>;

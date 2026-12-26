import { z } from 'zod';
import { apiErrorSchema } from './errors';

/**
 * Pausa pelo limite global de gasto diário (#132), já resolvida para a
 * conta de quem pergunta. Não diz o valor gasto nem o motivo interno.
 *
 * - `free`: o uso grátis do Free está parado, texto e imagem, e a conta não tem
 *   saldo pago; quem tem segue com ele, e os planos pagos também.
 * - `all`: todos os planos estão parados.
 */
export const servicePauseSchema = z.object({
  scope: z.enum(['free', 'all']),
  /** Quando volta: a próxima meia-noite de Brasília. */
  resumesAt: z.iso.datetime(),
});

export type ServicePause = z.infer<typeof servicePauseSchema>;

/** `429` do envio recusado pela pausa: nada foi gravado, reservado nem cobrado. */
export const servicePausedErrorSchema = apiErrorSchema.extend({
  code: z.literal('SERVICE_PAUSED'),
  ...servicePauseSchema.shape,
  retryAfterSeconds: z.number().int().positive(),
});

export type ServicePausedError = z.infer<typeof servicePausedErrorSchema>;

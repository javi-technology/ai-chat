import { z } from 'zod';

/** Contrato da rota de verificação de saúde da API (`GET /health`). */
export const healthResponseSchema = z.object({
  status: z.literal('ok'),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;

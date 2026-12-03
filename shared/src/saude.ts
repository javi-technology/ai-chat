import { z } from 'zod';

/** Contrato da rota de verificação de saúde da API (`GET /saude`). */
export const respostaSaudeSchema = z.object({
  status: z.literal('ok'),
});

export type RespostaSaude = z.infer<typeof respostaSaudeSchema>;

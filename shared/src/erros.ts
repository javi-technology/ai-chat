import { z } from 'zod';

/** Corpo de erro da API: `code` em inglês para máquina, `message` em pt-BR para a tela. */
export const erroApiSchema = z.object({
  code: z.string().min(1),
  message: z.string().min(1),
});

export type ErroApi = z.infer<typeof erroApiSchema>;

/**
 * `402` quando o saldo livre não cobre o pior caso da mensagem. Traz os
 * modelos que o saldo livre cobre (do mais barato) e se há recarga, que só
 * existe depois do gateway (#10).
 */
export const erroSaldoInsuficienteSchema = erroApiSchema.extend({
  code: z.literal('SALDO_INSUFICIENTE'),
  alternativeModels: z.array(z.string().min(1)),
  topupAvailable: z.boolean(),
});

export type ErroSaldoInsuficiente = z.infer<typeof erroSaldoInsuficienteSchema>;

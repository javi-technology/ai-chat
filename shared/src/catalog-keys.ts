// Só importa o `zod`: os scripts de operação carregam este arquivo direto no Node.
import { z } from 'zod';

/** Faixas de modelo do catálogo (bloco 1): Básico, Padrão, Avançado e Premium. */
export const tierSchema = z.enum(['basic', 'standard', 'advanced', 'premium']);

export type Tier = z.infer<typeof tierSchema>;

/**
 * Marcas da lista pública do chat (#92), na ordem da tela. A interface mostra
 * só a marca, nunca o nome técnico do modelo.
 */
export const BRANDS = ['claude', 'gpt', 'gemini'] as const;

export const brandSchema = z.enum(BRANDS);

export type Brand = z.infer<typeof brandSchema>;

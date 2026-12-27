import { z } from 'zod';
import type { AcceptedImageType } from './chat';

/**
 * Geração de imagem no chat (#126): só a descrição atual vai ao modelo, sem
 * histórico nem imagem anexada (decisão do dono e parecer do Ateliê).
 */

/** Tamanho máximo da descrição, em caracteres (~1.300 tokens pela estimativa). */
export const MAX_IMAGE_PROMPT_CHARS = 4000;

/**
 * Tokens de saída reservados por imagem, a preço de saída de imagem: a
 * imagem 1K do Gemini usa ~1.290 tokens; a folga cobre o raciocínio. A
 * `/api/v1/images` não aceita `max_tokens`, então o número só vale para a
 * reserva; o acerto é pelo custo real.
 */
export const IMAGE_GENERATION_MAX_OUTPUT_TOKENS = 2048;

/** Tokens de saída de uma imagem típica (1K do Gemini), para o custo indicativo. */
export const IMAGE_GENERATION_TYPICAL_OUTPUT_TOKENS = 1290;

/** Maior imagem gerada aceita, decodificada (4 MB); fica no Storage, não no Firestore. */
export const MAX_GENERATED_IMAGE_BYTES = 4 * 1024 * 1024;

/** `POST /images` e `POST /conversations/:id/images`: um `requestId` novo a cada envio. */
export const generateImageRequestSchema = z
  .strictObject({
    requestId: z.uuid(),
    prompt: z.string().trim().min(1).max(MAX_IMAGE_PROMPT_CHARS),
    /**
     * A tela anunciou esta imagem como a grátis do dia (#132). Com a grátis
     * parada pelo limite diário, a API recusa em vez de cobrar o saldo pago.
     */
    announcedFree: z.boolean().optional(),
    /** "Gerar imagem" no cartão de desambiguação (#152): a descrição é a do cartão. */
    intentId: z.string().min(1).optional(),
    /** "Tentar de novo" depois da falha (#152): gera pela descrição já gravada. */
    retryOf: z.string().min(1).optional(),
  })
  // O cartão e a nova tentativa se excluem (#152).
  .refine((body) => body.intentId === undefined || body.retryOf === undefined, {
    path: ['retryOf'],
  });

export type GenerateImageRequest = z.infer<typeof generateImageRequestSchema>;

/**
 * Imagens grátis por dia no Free (#151, decisão do dono; eram 1 na #126). Não
 * há limite por conversa: da 6ª em diante no dia, a imagem é paga.
 */
export const FREE_IMAGES_PER_DAY = 5;

/** Custo da imagem no `GET /catalog`, em micropontos pelo fator vigente. */
export const imageGenerationSchema = z.object({
  /** Imagem típica: a tela mostra "~N pts por imagem". */
  indicativeMicropoints: z.number().int().nonnegative(),
  /** Reserva de pior caso: com saldo abaixo dela, o botão explica e não gera. */
  worstCaseMicropoints: z.number().int().nonnegative(),
  /**
   * Imagens grátis do dia, só no Free (#151): quantas restam hoje, de
   * `limit` a 0 (esgotadas), renovando à meia-noite de São Paulo com a
   * franquia diária. `null` nos planos pagos, que pagam toda imagem e não
   * veem contagem, e no Free com elas paradas pelo limite diário (#132).
   */
  dailyFree: z
    .object({
      remaining: z.number().int().nonnegative(),
      limit: z.number().int().positive(),
    })
    .refine(({ remaining, limit }) => remaining <= limit)
    .nullable(),
});

export type ImageGeneration = z.infer<typeof imageGenerationSchema>;

/** Imagem gerada no evento `done` do envio: o anexo da resposta e se foi a grátis do dia. */
export const generatedImageEventSchema = z.object({
  attachmentId: z.string().min(1),
  dailyFree: z.boolean(),
});

const EXTENSIONS: Record<AcceptedImageType, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

/** Nome do download: `javi-chat-imagem-AAAAMMDD-HHmm.<ext>`, no horário de São Paulo. */
export function generatedImageFileName(at: Date, mimeType: AcceptedImageType): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(at)
      .map(({ type, value }) => [type, value]),
  ) as Record<string, string>;
  const day = `${parts['year'] ?? ''}${parts['month'] ?? ''}${parts['day'] ?? ''}`;
  const time = `${parts['hour'] ?? ''}${parts['minute'] ?? ''}`;
  return `javi-chat-imagem-${day}-${time}.${EXTENSIONS[mimeType]}`;
}

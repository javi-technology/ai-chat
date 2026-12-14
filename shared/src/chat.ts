import { z } from 'zod';
import { planIdSchema } from './account';

/** Faixas de modelo do catálogo (bloco 1): Básico, Padrão, Avançado e Premium. */
export const tierSchema = z.enum(['basic', 'standard', 'advanced', 'premium']);

export type Tier = z.infer<typeof tierSchema>;

/**
 * Tamanho máximo de uma mensagem, em caracteres (~33 mil tokens pela
 * estimativa). Constante técnica contra corpos abusivos, abaixo do limite do
 * corpo JSON da API; o limite de negócio continua sendo o contexto do plano
 * (`CONTEXT_TOO_LONG`).
 */
export const MAX_MESSAGE_CHARS = 100_000;

/** `POST /conversations/:id/messages`: o cliente gera um `requestId` novo a cada envio. */
export const sendMessageRequestSchema = z.object({
  requestId: z.uuid(),
  modelId: z.string().min(1),
  content: z.string().trim().min(1),
});

export type SendMessageRequest = z.infer<typeof sendMessageRequestSchema>;

export const conversationTitleSchema = z.string().trim().min(1).max(100);

/** `POST /conversations` e `PATCH /conversations/:id`. */
export const conversationTitleRequestSchema = z.object({ title: conversationTitleSchema });

export type ConversationTitleRequest = z.infer<typeof conversationTitleRequestSchema>;

export const conversationResponseSchema = z.object({ id: z.string().min(1), title: z.string() });

export type ConversationResponse = z.infer<typeof conversationResponseSchema>;

const TITLE_LENGTH = 60;

/** Título padrão de uma conversa nova: o começo da primeira mensagem, numa linha. */
export function titleFromFirstMessage(content: string): string {
  const line = content.replace(/\s+/g, ' ').trim();
  if (line.length <= TITLE_LENGTH) return line;
  return `${line.slice(0, TITLE_LENGTH - 1).trimEnd()}…`;
}

/** Caracteres por token na estimativa (para cima, a favor da reserva). */
const CHARS_PER_TOKEN = 3;
/** Tokens de formatação de cada mensagem no contexto (papel e separadores). */
const TOKENS_PER_MESSAGE = 4;

/** Estimativa conservadora de tokens de um texto. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / CHARS_PER_TOKEN);
}

/** Tokens de entrada estimados de uma conversa (todas as mensagens enviadas ao modelo). */
export function estimateContextTokens(contents: readonly string[]): number {
  return contents.reduce((sum, text) => sum + estimateTokens(text) + TOKENS_PER_MESSAGE, 0);
}

/**
 * Fração do contexto efetivo a partir da qual a conversa é "longa" e a
 * interface sugere um novo chat (bloco 1). Proposta, pendente de confirmação.
 */
export const LONG_CONVERSATION_RATIO = 0.5;

export function isLongConversation(contextTokens: number, contextLimit: number): boolean {
  return contextTokens >= contextLimit * LONG_CONVERSATION_RATIO;
}

export const catalogModelSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  /** Custo indicativo de uma mensagem típica, em micropontos. */
  indicativeMicropoints: z.number().int().nonnegative(),
  /** Contexto efetivo: o menor entre o do plano e o do modelo. */
  contextTokens: z.number().int().positive(),
  /** O modelo aceita imagem na entrada (#83); `false` quando o catálogo não diz. */
  acceptsImages: z.boolean(),
});

export type CatalogModel = z.infer<typeof catalogModelSchema>;

/** `GET /catalog`: faixas do catálogo; as que o plano não libera vêm com `available: false`. */
export const catalogResponseSchema = z.object({
  planId: planIdSchema,
  tiers: z.array(
    z.object({ tier: tierSchema, available: z.boolean(), models: z.array(catalogModelSchema) }),
  ),
});

export type CatalogResponse = z.infer<typeof catalogResponseSchema>;

/** Eventos SSE da resposta (`data: <json>`). */
export const streamEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('start'),
    /** Conversa da mensagem; num chat novo, criada junto com o envio aceito. */
    conversationId: z.string().min(1),
    userMessageId: z.string().min(1),
    assistantMessageId: z.string().min(1),
  }),
  z.object({ type: z.literal('delta'), text: z.string() }),
  /** `emptyResponse`: o raciocínio consumiu tudo e nada foi entregue (consumo estornado). */
  z.object({ type: z.literal('done'), emptyResponse: z.boolean() }),
  z.object({ type: z.literal('error'), code: z.string().min(1), message: z.string().min(1) }),
]);

export type StreamEvent = z.infer<typeof streamEventSchema>;

import { z } from 'zod';
import { planIdSchema } from './account';
import { balanceSummarySchema } from './balance';
import { brandSchema, type Brand } from './catalog-keys';
import { generatedImageEventSchema, imageGenerationSchema } from './image-generation';
import { servicePauseSchema } from './service-pause';

/**
 * Tamanho máximo de uma mensagem, em caracteres (~33 mil tokens pela
 * estimativa). Constante técnica contra corpos abusivos, abaixo do limite do
 * corpo JSON da API; o limite de negócio continua sendo o contexto do plano
 * (`CONTEXT_TOO_LONG`).
 */
export const MAX_MESSAGE_CHARS = 100_000;

/** Imagens por mensagem (#83, decisão do dono). */
export const MAX_IMAGES_PER_MESSAGE = 1;

/** Formatos aceitos no anexo (#83); o cliente recomprime em JPEG antes do envio. */
export const ACCEPTED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export type AcceptedImageType = (typeof ACCEPTED_IMAGE_TYPES)[number];

/** Tamanho máximo do arquivo escolhido ou colado, antes da recompressão (10 MB). */
export const MAX_IMAGE_FILE_BYTES = 10 * 1024 * 1024;

/** Maior lado da imagem enviada, em pixels: teto útil dos modelos de visão. */
export const MAX_IMAGE_DIMENSION = 1568;

/**
 * Tamanho máximo da imagem já comprimida (700 KB, antes do base64): o data
 * URL cabe num documento do Firestore (1 MiB) e no corpo da API.
 */
export const MAX_IMAGE_BYTES = 700 * 1024;

const imageDimension = z.number().int().positive().max(MAX_IMAGE_DIMENSION);

/** Imagem anexada: data URL em base64; formato e tamanho são conferidos na API. */
export const imageInputSchema = z.object({
  dataUrl: z.string().startsWith('data:image/'),
  width: imageDimension,
  height: imageDimension,
});

export type ImageInput = z.infer<typeof imageInputSchema>;

/**
 * `POST /conversations/:id/messages`: o cliente gera um `requestId` novo a
 * cada envio. Texto opcional quando há imagem (#83).
 *
 * `idempotencyKey` (#123) identifica a mensagem, não a requisição: o reenvio
 * do mesmo rascunho devolvido ao compositor repete a chave, com outro
 * `requestId` (a reserva é por requisição). Opcional só para a aba aberta
 * antes do deploy, que segue enviando sem ela.
 */
export const sendMessageRequestSchema = z
  .object({
    requestId: z.uuid(),
    idempotencyKey: z.uuid().optional(),
    modelId: z.string().min(1),
    content: z.string().trim(),
    images: z.array(imageInputSchema).max(MAX_IMAGES_PER_MESSAGE).optional(),
    /**
     * "Responder em texto" no cartão de desambiguação (#152): o texto é o do
     * cartão e a imagem guardada nele vai junto; a mensagem não manda `images`.
     */
    intentId: z.string().min(1).optional(),
    /**
     * "Responder em texto" depois da falha da imagem (#152): a descrição já
     * gravada (o id da mensagem) é a pergunta, sem gravar outra.
     */
    retryOf: z.string().min(1).optional(),
  })
  .refine((body) => body.content !== '' || (body.images?.length ?? 0) > 0, {
    path: ['content'],
  })
  // Cartão e nova tentativa (#152) se excluem; a imagem do cartão é a guardada
  // nele e a descrição da falha não tem imagem: `images` junto é recusado.
  .refine((body) => body.intentId === undefined || body.retryOf === undefined, {
    path: ['retryOf'],
  })
  .refine(
    (body) =>
      (body.intentId === undefined && body.retryOf === undefined) ||
      (body.images?.length ?? 0) === 0,
    { path: ['images'] },
  );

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
  // Mensagem só com imagem (#83).
  if (line === '') return 'Imagem';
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

/**
 * Teto de tokens de uma imagem de até `MAX_IMAGE_DIMENSION` px, a favor da
 * reserva: Claude ~1.600, GPT-4o/4.1 ~800 a 2.500, Gemini 258. O custo real
 * vem do `usage` da OpenRouter.
 */
export const IMAGE_TOKENS_ESTIMATE = 3000;

export function estimateImageTokens(count: number): number {
  return count * IMAGE_TOKENS_ESTIMATE;
}

/** Marcador que fica no texto no lugar de uma imagem que o leitor não recebe. */
const IMAGE_MARKER = '[imagem]';

/**
 * Texto com um marcador por imagem: anexo do histórico, que não vai ao modelo
 * (#105), e tudo o que vai ao classificador. A web usa a mesma conta no aviso
 * de conversa longa.
 */
export function withImageMarkers(content: string, images: number): string {
  return [content, ...Array<string>(images).fill(IMAGE_MARKER)]
    .filter((part) => part !== '')
    .join('\n');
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

/** Nome público de cada marca: é o nome acessível da opção no seletor. */
export const BRAND_LABELS: Record<Brand, string> = {
  claude: 'Claude',
  gpt: 'GPT',
  gemini: 'Gemini',
};

/**
 * Outro modelo respondeu no lugar do pedido (#131), pela marca. As duas são
 * iguais quando a troca foi entre modelos da mesma marca.
 */
export const modelFallbackSchema = z.object({ requested: brandSchema, served: brandSchema });

export type ModelFallback = z.infer<typeof modelFallbackSchema>;

export const catalogModelSchema = z.object({
  /** Id do `models/{id}`: vai no envio, nunca aparece na tela. */
  id: z.string().min(1),
  brand: brandSchema,
  /** Custo indicativo de uma mensagem típica, em micropontos. */
  indicativeMicropoints: z.number().int().nonnegative(),
  /** Contexto efetivo: o menor entre o do plano e o do modelo. */
  contextTokens: z.number().int().positive(),
  /** O modelo aceita imagem na entrada (#83); `false` quando o catálogo não diz. */
  acceptsImages: z.boolean(),
});

export type CatalogModel = z.infer<typeof catalogModelSchema>;

/**
 * Motivo de o assinante ver só os modelos do Free: o saldo pago não cobre
 * nenhuma mensagem e vale a cota diária (#92). Não há rebaixamento com saldo
 * que ainda cobre algum modelo acessível (#102).
 */
export const freeModelsReasonSchema = z.enum(['free_quota']);

export type FreeModelsReason = z.infer<typeof freeModelsReasonSchema>;

/**
 * `GET /catalog`: os modelos do plano do usuário e dos planos inferiores
 * (#102), na ordem de `BRANDS` e, dentro da marca, do mais caro para o mais
 * barato. Não há itens de planos superiores, nem indicação do plano de cada
 * modelo. Traz também o resumo do saldo (#91).
 */
export const catalogResponseSchema = z.object({
  planId: planIdSchema,
  /**
   * `null`: `models` são todos os acessíveis no plano. `free_quota`: o saldo
   * pago do assinante não cobre a menor mensagem de nenhum deles, e `models`
   * são só os do Free, com o aviso da cota diária na tela.
   */
  freeModels: freeModelsReasonSchema.nullable(),
  models: z
    .array(catalogModelSchema)
    .refine((models) => new Set(models.map((m) => `${m.brand}/${m.id}`)).size === models.length, {
      error: 'Modelo repetido na mesma marca.',
    }),
  balance: balanceSummarySchema,
  /** Geração de imagem (#126), em todos os planos; `null` com o modelo indisponível. */
  imageGeneration: imageGenerationSchema.nullable(),
  /**
   * Pausa pelo limite diário (#132); `null` sem pausa. Com `paidBalance`, é só
   * um aviso: o envio segue com o saldo pago. O padrão cobre a web nova
   * falando com a API anterior durante o deploy.
   */
  pause: servicePauseSchema.nullable().default(null),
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
    /** Franquia do Free parada (#132): esta mensagem sai do saldo pago. */
    pause: servicePauseSchema.optional(),
  }),
  z.object({ type: z.literal('delta'), text: z.string() }),
  /**
   * `emptyResponse`: o raciocínio consumiu tudo e nada foi entregue (consumo
   * estornado). `image`: a imagem gerada (#126), já gravada na resposta.
   * `fallback`: outro modelo respondeu (#131); ausente quando foi o pedido.
   */
  z.object({
    type: z.literal('done'),
    emptyResponse: z.boolean(),
    image: generatedImageEventSchema.optional(),
    fallback: modelFallbackSchema.optional(),
  }),
  z.object({ type: z.literal('error'), code: z.string().min(1), message: z.string().min(1) }),
]);

export type StreamEvent = z.infer<typeof streamEventSchema>;

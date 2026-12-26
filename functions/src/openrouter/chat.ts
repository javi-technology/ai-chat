import { EventSourceParserStream } from 'eventsource-parser/stream';
import { logger } from 'firebase-functions';
import { usdToNanoUsd } from '../billing/conversion';
import { errorLogFields } from '../error-log';
import {
  contentBlockedError,
  modelUnavailableError,
  serviceBusyError,
  serviceUnavailableError,
  type HttpError,
} from '../errors';
import {
  isInFlightBudget,
  isSpendLimit,
  knownErrorCode,
  knownErrorType,
  knownLimitSource,
  knownProvider,
  knownStatus,
} from './error-vocabulary';
import { providerPreference, reasoningPreference, type Tier } from './provider';

const CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

export interface ChatMessage {
  /** `system` só para a política de segurança (#57), nunca texto do usuário. */
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** Imagens da mensagem do usuário como data URL (#83); vão como `image_url`. */
  images?: readonly string[];
}

/** Parte do `content` multimodal da OpenRouter (formato da API da OpenAI). */
export type ContentPart =
  { type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } };

/** Mensagem no formato do corpo: texto simples ou, com imagem, lista de partes. */
export interface WireMessage {
  role: ChatMessage['role'];
  content: string | ContentPart[];
}

function toWireMessage({ role, content, images = [] }: ChatMessage): WireMessage {
  if (images.length === 0) return { role, content };
  const parts: ContentPart[] = content === '' ? [] : [{ type: 'text', text: content }];
  for (const url of images) parts.push({ type: 'image_url', image_url: { url } });
  return { role, content: parts };
}

export interface ChatCompletionInput {
  /** Slug do modelo na OpenRouter. */
  model: string;
  /** Slugs dos modelos reserva, em ordem de tentativa (#131). */
  fallbacks?: readonly string[];
  tier: Tier;
  /** `max_tokens` do plano; inclui os tokens de raciocínio. */
  maxTokens: number;
  messages: readonly ChatMessage[];
}

/**
 * Corpo do `chat/completions`. ZDR e `data_collection: "deny"` em toda
 * requisição (bloco 4); nas faixas caras, `provider.order` com os provedores
 * que cancelam no abort (bloco 1). Os slugs foram conferidos contra
 * `GET /api/v1/providers` em 2026-12-03 (inclusive `xai`). Em Básico e
 * Padrão o raciocínio vai desligado (bloco 1). Mensagem com imagem vira
 * `content` multimodal (#83). Com `fallbacks`, a OpenRouter tenta `model` e
 * depois os de `models`, em ordem, quando ele falha (#131); `provider` e o
 * `max_tokens` valem para todos.
 */
export function chatCompletionBody({
  model,
  fallbacks = [],
  tier,
  maxTokens,
  messages,
}: ChatCompletionInput) {
  return {
    model,
    ...(fallbacks.length > 0 ? { models: [...fallbacks] } : {}),
    messages: messages.map(toWireMessage),
    stream: true,
    max_tokens: maxTokens,
    provider: { zdr: true, data_collection: 'deny', ...providerPreference(tier) },
    ...reasoningPreference(tier),
  };
}

export type ChatCompletionBody = ReturnType<typeof chatCompletionBody>;

export interface OpenChatOptions {
  apiKey: string;
  /** Só para o log. */
  requestId: string;
  signal: AbortSignal;
  fetch?: typeof fetch;
}

/**
 * Motivo do erro da OpenRouter, só com valores do vocabulário fechado. Sem a
 * mensagem, que pode repetir o conteúdo.
 */
export interface UpstreamErrorDetail {
  provider: string | null;
  errorCode: string | number | null;
  errorType: string | null;
  /** `metadata.limit_source`: o limite que recusou o pedido (#11). */
  limitSource: string | null;
}

interface RawError {
  code?: unknown;
  metadata?: { error_type?: unknown; provider_name?: unknown; limit_source?: unknown } | null;
}

/** Lê só os campos da lista fechada; `raw` é o corpo de erro ou o evento SSE. */
function toErrorDetail(raw: unknown): UpstreamErrorDetail {
  const body = raw as { error?: RawError | null; provider?: unknown } | null;
  const error = body?.error;
  return {
    provider: knownProvider(error?.metadata?.provider_name ?? body?.provider),
    errorCode: knownErrorCode(error?.code),
    errorType: knownErrorType(error?.metadata?.error_type),
    limitSource: knownLimitSource(error?.metadata?.limit_source),
  };
}

const ERROR_BODY_MAX_BYTES = 64 * 1024;
const ERROR_BODY_TIMEOUT_MS = 1000;

/**
 * Corpo de uma recusa, com teto de tamanho e de tempo: o log não pode segurar
 * a liberação da reserva. Ilegível, cortado ou fora do formato fica sem dado.
 */
export async function readErrorDetail(response: Response): Promise<UpstreamErrorDetail> {
  const reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
  if (!reader) return toErrorDetail(null);
  const cancel = () => reader.cancel().catch(() => undefined);
  const timer = setTimeout(() => void cancel(), ERROR_BODY_TIMEOUT_MS);
  try {
    const decoder = new TextDecoder();
    let text = '';
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return toErrorDetail(JSON.parse(text));
      bytes += value.byteLength;
      if (bytes > ERROR_BODY_MAX_BYTES) {
        void cancel();
        return toErrorDetail(null);
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return toErrorDetail(null);
  } finally {
    clearTimeout(timer);
  }
}

/** Único log de erro da OpenRouter no chat: campos e valores fechados (#104). */
export function logUpstreamError(
  context: {
    requestId: string;
    /** `image`: a `/api/v1/images` da geração de imagem (#126). */
    phase: 'open' | 'stream' | 'image';
    status: number;
    model: string;
  },
  { provider, errorCode, errorType }: UpstreamErrorDetail,
): void {
  logger.warn('openrouter.upstream_error', {
    ...context,
    status: knownStatus(context.status),
    provider,
    errorCode,
    errorType,
  });
}

/**
 * Erro de negócio para a recusa da OpenRouter. O `403` serve à moderação e ao
 * limite de gasto; só o `limit_source` do corpo os separa (#11). Sem ele
 * (corpo ilegível ou valor desconhecido), vale o status. O `402` do orçamento
 * em voo é passageiro e tem log próprio (#131): não soa o alarme de saldo.
 */
export function upstreamError(
  status: number,
  { limitSource }: UpstreamErrorDetail,
  requestId: string,
): HttpError {
  if (status === 402 && isInFlightBudget(limitSource)) {
    logger.warn('openrouter.in_flight_budget', { requestId, status });
    return serviceBusyError();
  }
  // Limite da chave, do workspace ou do guardrail: derruba todos até virar ou subir.
  if ((status === 402 || status === 403) && isSpendLimit(limitSource)) {
    logger.error('openrouter.spend_limit_reached', { requestId, status, limitSource });
    return serviceUnavailableError();
  }
  // Moderação da OpenRouter ou do provedor (bloco 6).
  if (status === 403) return contentBlockedError();
  // Crédito da conta da OpenRouter acabou: derruba todos (bloco 8).
  if (status === 402) {
    logger.error('openrouter.out_of_credits');
    return serviceUnavailableError();
  }
  return modelUnavailableError();
}

/**
 * Abre o stream da resposta. Erro antes do primeiro byte vira `HttpError`
 * para o chamador liberar a reserva; abort do `signal` é repassado como está.
 */
export async function openChatStream(
  body: ChatCompletionBody,
  { apiKey, requestId, signal, fetch: fetchFn = fetch }: OpenChatOptions,
): Promise<ReadableStream<Uint8Array>> {
  let response: Response;
  try {
    response = await fetchFn(CHAT_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    logger.warn('openrouter.network_error', {
      requestId,
      model: body.model,
      ...errorLogFields(error),
    });
    throw modelUnavailableError();
  }
  if (!response.ok || !response.body) {
    const { status } = response;
    const detail = await readErrorDetail(response);
    logUpstreamError({ requestId, phase: 'open', status, model: body.model }, detail);
    throw upstreamError(status, detail, requestId);
  }
  return response.body;
}

export interface ChatUsage {
  costNanoUsd: number;
  tokensIn: number | null;
  tokensOut: number | null;
  /** `usage.completion_tokens_details.reasoning_tokens`; `null` se não veio. */
  reasoningTokens: number | null;
}

/** Um chunk do stream, já normalizado. */
export interface ChatChunk {
  /** Id da geração (para o `GET /generation` no abort). */
  generationId: string | null;
  /** Modelo efetivamente servido. */
  model: string | null;
  /** Texto entregue ao usuário (sem o raciocínio). */
  text: string;
  finishReason: string | null;
  /** `usage` com custo válido; `null` quando não veio ou veio sem custo. */
  usage: ChatUsage | null;
  /**
   * `reasoning_tokens` do `usage`, lido mesmo quando o custo falta (o aviso
   * de raciocínio não depende do custo); `null` quando não veio.
   */
  reasoningTokens: number | null;
  /** Erro no meio do stream; `null` quando não houve. */
  error: UpstreamErrorDetail | null;
}

interface RawChunk {
  id?: unknown;
  model?: unknown;
  error?: unknown;
  choices?: { delta?: { content?: unknown }; finish_reason?: unknown }[];
  usage?: {
    prompt_tokens?: unknown;
    completion_tokens?: unknown;
    completion_tokens_details?: { reasoning_tokens?: unknown } | null;
    cost?: unknown;
  };
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function countOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function toUsage(raw: RawChunk['usage']): ChatUsage | null {
  if (!raw) return null;
  const costNanoUsd = usdToNanoUsd(raw.cost);
  if (costNanoUsd === null) {
    logger.warn('openrouter.usage_without_cost');
    return null;
  }
  return {
    costNanoUsd,
    tokensIn: countOrNull(raw.prompt_tokens),
    tokensOut: countOrNull(raw.completion_tokens),
    reasoningTokens: countOrNull(raw.completion_tokens_details?.reasoning_tokens),
  };
}

function toChunk(raw: RawChunk): ChatChunk {
  const choice = raw.choices?.[0];
  const content = choice?.delta?.content;
  return {
    generationId: stringOrNull(raw.id),
    model: stringOrNull(raw.model),
    text: typeof content === 'string' ? content : '',
    finishReason: stringOrNull(choice?.finish_reason),
    usage: toUsage(raw.usage),
    reasoningTokens: countOrNull(raw.usage?.completion_tokens_details?.reasoning_tokens),
    error: raw.error === undefined ? null : toErrorDetail(raw),
  };
}

/**
 * Lê o SSE da OpenRouter até `[DONE]` ou o fim do corpo. Comentários
 * (`: OPENROUTER PROCESSING`) são ignorados pelo parser.
 */
export async function* readChatStream(
  stream: ReadableStream<Uint8Array>,
): AsyncGenerator<ChatChunk> {
  const events = stream
    // O tipo do TextDecoderStream no lib DOM aceita BufferSource na escrita.
    .pipeThrough(new TextDecoderStream() as ReadableWritablePair<string, Uint8Array>)
    .pipeThrough(new EventSourceParserStream());
  for await (const event of events) {
    if (event.data === '[DONE]') return;
    let raw: RawChunk;
    try {
      raw = JSON.parse(event.data) as RawChunk;
    } catch {
      logger.warn('openrouter.invalid_chunk');
      continue;
    }
    yield toChunk(raw);
  }
}

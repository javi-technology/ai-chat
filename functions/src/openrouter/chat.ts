import { EventSourceParserStream } from 'eventsource-parser/stream';
import { logger } from 'firebase-functions';
import { usdToNanoUsd } from '../billing/conversion';
import {
  contentBlockedError,
  modelUnavailableError,
  serviceUnavailableError,
  type HttpError,
} from '../errors';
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
 * `content` multimodal (#83).
 */
export function chatCompletionBody({ model, tier, maxTokens, messages }: ChatCompletionInput) {
  return {
    model,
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
  signal: AbortSignal;
  fetch?: typeof fetch;
}

function upstreamError(status: number): HttpError {
  // Moderação da OpenRouter ou do provedor (bloco 6).
  if (status === 403) return contentBlockedError();
  // Crédito da conta da OpenRouter acabou: derruba todos (bloco 8).
  if (status === 402) {
    logger.error('openrouter.out_of_credits');
    return serviceUnavailableError();
  }
  logger.warn('openrouter.upstream_error', { status });
  return modelUnavailableError();
}

/**
 * Abre o stream da resposta. Erro antes do primeiro byte vira `HttpError`
 * para o chamador liberar a reserva; abort do `signal` é repassado como está.
 */
export async function openChatStream(
  body: ChatCompletionBody,
  { apiKey, signal, fetch: fetchFn = fetch }: OpenChatOptions,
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
    logger.warn('openrouter.network_error');
    throw modelUnavailableError();
  }
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw upstreamError(response.status);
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
  /** Erro no meio do stream. */
  error: boolean;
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

function toUsage(raw: RawChunk['usage']): ChatUsage | null {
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
    error: raw.error !== undefined,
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

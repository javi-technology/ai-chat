/**
 * OpenRouter simulada nos testes: nenhum teste chama a API real. Cada item
 * vira um evento SSE `data:`; texto que começa com `:` vira comentário.
 */
export type SseItem = string | Record<string, unknown>;

function encode(item: SseItem): string {
  if (typeof item === 'string' && item.startsWith(':')) return `${item}\n\n`;
  return `data: ${typeof item === 'string' ? item : JSON.stringify(item)}\n\n`;
}

/** Corpo SSE que entrega os itens de uma vez e fecha. */
export function sseBody(items: readonly SseItem[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const item of items) controller.enqueue(encoder.encode(encode(item)));
      controller.close();
    },
  });
}

export function sseResponse(items: readonly SseItem[]): Response {
  return new Response(sseBody(items), {
    status: 200,
    headers: { 'Content-Type': 'text/event-stream' },
  });
}

/**
 * Stream controlado pelo teste: `push` entrega itens, `end` fecha. Respeita o
 * `signal` do fetch: abortar fecha o corpo com erro, como a rede real.
 */
export function controlledSse(signal?: AbortSignal | null) {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  let aborted = false;
  signal?.addEventListener('abort', () => {
    aborted = true;
    controller.error(new DOMException('aborted', 'AbortError'));
  });
  return {
    response: new Response(body, { status: 200 }),
    push(...items: SseItem[]) {
      for (const item of items) controller.enqueue(encoder.encode(encode(item)));
    },
    end() {
      controller.close();
    },
    get aborted() {
      return aborted;
    },
  };
}

/** Chunk de conteúdo no formato da OpenRouter. */
export function contentChunk(text: string, id = 'gen-test', model = 'served/model') {
  return { id, model, choices: [{ delta: { content: text } }] };
}

/** Último chunk com `usage` (custo em USD). */
export function usageChunk(
  costUsd: number,
  { id = 'gen-test', model = 'served/model', finishReason = 'stop' } = {},
) {
  return [
    { id, model, choices: [{ delta: { content: '' }, finish_reason: finishReason }] },
    {
      id,
      model,
      choices: [],
      usage: { prompt_tokens: 10, completion_tokens: 5, cost: costUsd },
    },
    '[DONE]',
  ];
}

/**
 * Resposta da `/api/v1/images` (#126) no formato documentado: a imagem em
 * `b64_json`, o custo em `usage.cost` (USD) e a geração no cabeçalho.
 */
export function imageResponse({
  bytes,
  costUsd = 0.0013,
  generationId = 'gen-img-test',
  mediaType = 'image/png',
  data,
  usage = true,
}: {
  bytes?: Buffer;
  costUsd?: number;
  generationId?: string | null;
  mediaType?: string;
  /** Substitui o `data` inteiro (ex.: `[]` no bloqueio sem imagem). */
  data?: unknown;
  usage?: boolean;
} = {}): Response {
  const body = {
    created: 1,
    data: data ?? (bytes ? [{ b64_json: bytes.toString('base64'), media_type: mediaType }] : []),
    ...(usage
      ? { usage: { prompt_tokens: 12, completion_tokens: 1290, total_tokens: 1302, cost: costUsd } }
      : {}),
  };
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: {
      'content-type': 'application/json',
      ...(generationId ? { 'X-Generation-Id': generationId } : {}),
    },
  });
}

import { logger } from 'firebase-functions';
import { MAX_GENERATED_IMAGE_BYTES } from '@ai-chat/shared';
import { errorLogFields } from '../error-log';
import { modelUnavailableError } from '../errors';
import { logUpstreamError, readErrorDetail, toUsage, upstreamError, type ChatUsage } from './chat';

const IMAGES_URL = 'https://openrouter.ai/api/v1/images';

/**
 * Corpo da `POST /api/v1/images` (#126): uma imagem 1K quadrada (`1:1`, para
 * o espaço reservado da tela não saltar), em base64 (a resposta com ZDR vem
 * sempre em `b64_json`). ZDR e `data_collection: "deny"` como no chat (bloco
 * 4); hoje só o Google Vertex atende com ZDR. Sem streaming: o modelo não
 * oferece.
 */
export function imageGenerationBody({ model, prompt }: { model: string; prompt: string }) {
  return {
    model,
    prompt,
    n: 1,
    resolution: '1K',
    aspect_ratio: '1:1',
    response_format: 'b64_json',
    provider: { zdr: true, data_collection: 'deny' },
  };
}

export type ImageGenerationBody = ReturnType<typeof imageGenerationBody>;

export interface ImageRequestOptions {
  apiKey: string;
  /** Só para o log. */
  requestId: string;
  signal: AbortSignal;
  fetch?: typeof fetch;
}

export interface ImageResult {
  /** Imagem gerada, ainda sem conferir formato e tamanho; `null` sem imagem. */
  image: { bytes: Buffer; mediaType: string | null } | null;
  /** `X-Generation-Id`, para a reconciliação quando o custo não vem. */
  generationId: string | null;
  usage: ChatUsage | null;
}

interface RawImageBody {
  data?: unknown;
  usage?: Parameters<typeof toUsage>[0];
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/** Base64 de uma imagem no limite (`MAX_GENERATED_IMAGE_BYTES`): 4 caracteres a cada 3 bytes. */
const MAX_BASE64_CHARS = Math.ceil(MAX_GENERATED_IMAGE_BYTES / 3) * 4;

function firstImage(data: unknown): ImageResult['image'] {
  if (!Array.isArray(data)) return null;
  const first = data[0] as { b64_json?: unknown; media_type?: unknown } | undefined;
  const b64 = first?.b64_json;
  // Confere o tamanho antes da regex e do `Buffer.from`: nada de decodificar o que será recusado.
  if (typeof b64 !== 'string' || b64.length > MAX_BASE64_CHARS || b64.length % 4 !== 0) {
    return null;
  }
  if (!BASE64.test(b64)) return null;
  const mediaType = first?.media_type;
  return {
    bytes: Buffer.from(b64, 'base64'),
    mediaType: typeof mediaType === 'string' && mediaType !== '' ? mediaType : null,
  };
}

/**
 * Gera a imagem pela `/api/v1/images`, que responde só no fim (sem stream).
 * Erro HTTP vira `HttpError` (403 da moderação: `CONTENT_BLOCKED`; limite de
 * gasto: `SERVICE_UNAVAILABLE`, #11) com o log fechado da #104; abort do
 * `signal` é repassado como está. Resposta fora do formato não lança: vira "sem imagem", e o custo segue pelo `generationId`.
 */
export async function requestImage(
  body: ImageGenerationBody,
  { apiKey, requestId, signal, fetch: fetchFn = fetch }: ImageRequestOptions,
): Promise<ImageResult> {
  let response: Response;
  try {
    response = await fetchFn(IMAGES_URL, {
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
  if (!response.ok) {
    const { status } = response;
    const detail = await readErrorDetail(response);
    logUpstreamError({ requestId, phase: 'image', status, model: body.model }, detail);
    throw upstreamError(status, detail, requestId);
  }
  const generationId = response.headers.get('X-Generation-Id') || null;
  let raw: RawImageBody | null;
  try {
    raw = (await response.json()) as RawImageBody | null;
  } catch (error) {
    if (signal.aborted) throw error;
    logger.warn('openrouter.invalid_image_body', { requestId });
    return { image: null, generationId, usage: null };
  }
  const image = firstImage(raw?.data);
  if (!image && Array.isArray(raw?.data) && raw.data.length > 0) {
    logger.warn('openrouter.invalid_image_body', { requestId });
  }
  return { image, generationId, usage: raw?.usage ? toUsage(raw.usage) : null };
}

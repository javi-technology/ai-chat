import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, InjectionToken, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  ACCEPTED_IMAGE_TYPES,
  apiErrorSchema,
  catalogResponseSchema,
  generatedImageFileName,
  imageIntentResponseSchema,
  type ImageIntentRequest,
  type ImageIntentResponse,
  type CatalogResponse,
  type GenerateImageRequest,
  type SendMessageRequest,
  type StreamEvent,
} from '@ai-chat/shared';
import { ApiRequestError, toApiError } from '../api/account-api';
import { AuthGateway } from '../auth/auth-gateway';
import { APP_ENVIRONMENT } from '../environment';
import { SseDecoder } from './sse';

/** `fetch` do envio com streaming (o `HttpClient` não entrega o corpo aos poucos). */
export const CHAT_FETCH = new InjectionToken<typeof fetch>('CHAT_FETCH', {
  providedIn: 'root',
  factory: () => fetch.bind(globalThis),
});

const NETWORK_MESSAGE = 'Não foi possível falar com o servidor. Tente de novo.';

async function errorFromResponse(response: Response): Promise<ApiRequestError> {
  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    // Corpo que não é JSON: fica a mensagem genérica.
  }
  const parsed = apiErrorSchema.safeParse(body);
  if (!parsed.success) {
    return new ApiRequestError('NETWORK_ERROR', NETWORK_MESSAGE, response.status);
  }
  const details = Object.fromEntries(
    Object.entries(body as Record<string, unknown>).filter(
      ([key]) => key !== 'code' && key !== 'message',
    ),
  );
  return new ApiRequestError(parsed.data.code, parsed.data.message, response.status, details);
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

/** Imagem gerada baixada pela API (#126), com o nome do arquivo para salvar. */
export interface GeneratedImageFile {
  blob: Blob;
  fileName: string;
}

function fileNameOf(response: Response, blob: Blob): string {
  const header = response.headers.get('Content-Disposition') ?? '';
  const match = /filename="([^"]+)"/.exec(header);
  if (match?.[1]) return match[1];
  const type = ACCEPTED_IMAGE_TYPES.find((accepted) => accepted === blob.type);
  return generatedImageFileName(new Date(), type ?? 'image/png');
}

/** Rotas do chat na `api`, com o ID token no cabeçalho. */
@Injectable({ providedIn: 'root' })
export class ChatApi {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthGateway);
  private readonly fetch = inject(CHAT_FETCH);
  private readonly base = inject(APP_ENVIRONMENT).apiBaseUrl;

  async catalog(): Promise<CatalogResponse> {
    return catalogResponseSchema.parse(await this.request('GET', '/catalog'));
  }

  async renameConversation(id: string, title: string): Promise<void> {
    await this.request('PATCH', `/conversations/${encodeURIComponent(id)}`, { title });
  }

  async deleteConversation(id: string): Promise<void> {
    await this.request('DELETE', `/conversations/${encodeURIComponent(id)}`);
  }

  /**
   * Envia a mensagem e repassa os eventos do SSE. Erro antes do stream lança
   * `ApiRequestError`; o cancelamento pelo `signal` termina sem erro. Sem
   * `conversationId` (chat novo), o servidor cria a conversa só se aceitar o
   * envio e devolve o id no evento `start`.
   */
  async sendMessage(
    conversationId: string | null,
    request: SendMessageRequest,
    onEvent: (event: StreamEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    await this.stream(this.chatPath(conversationId, 'messages'), request, onEvent, signal);
  }

  /**
   * Gera uma imagem (#126) pelo mesmo SSE do envio: `start` e depois `done`
   * com `image.attachmentId`, ou `error`. Mesmas regras de erro e cancelamento
   * do `sendMessage`; cancelar depois do `start` só para a exibição.
   */
  async generateImage(
    conversationId: string | null,
    request: GenerateImageRequest,
    onEvent: (event: StreamEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    await this.stream(this.chatPath(conversationId, 'images'), request, onEvent, signal);
  }

  /**
   * Grava o cartão de desambiguação (#152) do prompt ambíguo na conversa (ou
   * num chat novo, que nasce com ele). Nada é cobrado; a escolha vai depois
   * pelo `sendMessage` ou pelo `generateImage`, com o `intentId`.
   */
  async createImageIntent(
    conversationId: string | null,
    request: ImageIntentRequest,
  ): Promise<ImageIntentResponse> {
    const path =
      conversationId === null
        ? '/image-intents'
        : `/conversations/${encodeURIComponent(conversationId)}/image-intents`;
    return imageIntentResponseSchema.parse(await this.request('POST', path, request));
  }

  /** Baixa a imagem gerada com o ID token (o Storage não é lido pelo cliente). */
  async generatedImage(conversationId: string, attachmentId: string): Promise<GeneratedImageFile> {
    let response: Response;
    try {
      const token = await this.auth.idToken();
      response = await this.fetch(
        `${this.base}/conversations/${encodeURIComponent(conversationId)}/images/${encodeURIComponent(attachmentId)}`,
        { headers: { Authorization: `Bearer ${token}` } },
      );
    } catch {
      throw new ApiRequestError('NETWORK_ERROR', NETWORK_MESSAGE, 0);
    }
    if (!response.ok) throw await errorFromResponse(response);
    const blob = await response.blob();
    return { blob, fileName: fileNameOf(response, blob) };
  }

  private chatPath(conversationId: string | null, resource: 'messages' | 'images'): string {
    return conversationId === null
      ? `${this.base}/${resource}`
      : `${this.base}/conversations/${encodeURIComponent(conversationId)}/${resource}`;
  }

  private async stream(
    url: string,
    request: SendMessageRequest | GenerateImageRequest,
    onEvent: (event: StreamEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const token = await this.auth.idToken();
      // Cancelado enquanto o token era renovado: nada sai.
      if (signal.aborted) return;
      const response = await this.fetch(url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(request),
        signal,
      });
      if (!response.ok || !response.body) throw await errorFromResponse(response);
      const decoder = new SseDecoder();
      const text = new TextDecoder();
      const reader = response.body.getReader();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        for (const event of decoder.push(text.decode(value, { stream: true }))) onEvent(event);
      }
    } catch (error) {
      if (signal.aborted || isAbort(error)) return;
      if (error instanceof ApiRequestError) throw error;
      throw new ApiRequestError('NETWORK_ERROR', NETWORK_MESSAGE, 0);
    }
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    const headers = new HttpHeaders({ Authorization: `Bearer ${await this.auth.idToken()}` });
    try {
      return await firstValueFrom(
        this.http.request(method, `${this.base}${path}`, { headers, body }),
      );
    } catch (error) {
      throw toApiError(error);
    }
  }
}

import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, InjectionToken, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  apiErrorSchema,
  catalogResponseSchema,
  conversationResponseSchema,
  type CatalogResponse,
  type ConversationResponse,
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

/** Rotas do chat na `chatApi`, com o ID token no cabeçalho. */
@Injectable({ providedIn: 'root' })
export class ChatApi {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthGateway);
  private readonly fetch = inject(CHAT_FETCH);
  private readonly base = inject(APP_ENVIRONMENT).apiBaseUrl;

  async catalog(): Promise<CatalogResponse> {
    return catalogResponseSchema.parse(await this.request('GET', '/catalog'));
  }

  async createConversation(title: string): Promise<ConversationResponse> {
    return conversationResponseSchema.parse(
      await this.request('POST', '/conversations', { title }),
    );
  }

  async renameConversation(id: string, title: string): Promise<void> {
    await this.request('PATCH', `/conversations/${encodeURIComponent(id)}`, { title });
  }

  async deleteConversation(id: string): Promise<void> {
    await this.request('DELETE', `/conversations/${encodeURIComponent(id)}`);
  }

  /**
   * Envia a mensagem e repassa os eventos do SSE. Erro antes do stream lança
   * `ApiRequestError`; o cancelamento pelo `signal` termina sem erro.
   */
  async sendMessage(
    conversationId: string,
    request: SendMessageRequest,
    onEvent: (event: StreamEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      const token = await this.auth.idToken();
      // Cancelado enquanto o token era renovado: nada sai.
      if (signal.aborted) return;
      const response = await this.fetch(
        `${this.base}/conversations/${encodeURIComponent(conversationId)}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(request),
          signal,
        },
      );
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

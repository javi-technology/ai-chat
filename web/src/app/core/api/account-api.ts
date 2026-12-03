import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import { apiErrorSchema, userProfileSchema, type UserProfile } from '@ai-chat/shared';
import { AuthGateway } from '../auth/auth-gateway';
import { APP_ENVIRONMENT } from '../environment';

/** Erro da API com o `code` do contrato e a `message` para a tela. */
export class ApiRequestError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
    /** Campos extras do corpo de erro (ex.: `alternativeModels` do `402`). */
    readonly details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = 'ApiRequestError';
  }
}

const NETWORK_MESSAGE = 'Não foi possível falar com o servidor. Tente de novo.';

/** Converte a falha do `HttpClient` no erro do contrato da API. */
export function toApiError(error: unknown): ApiRequestError {
  if (error instanceof HttpErrorResponse) {
    const body = apiErrorSchema.safeParse(error.error);
    if (body.success && error.status < 500) {
      return new ApiRequestError(body.data.code, body.data.message, error.status);
    }
    return new ApiRequestError('NETWORK_ERROR', NETWORK_MESSAGE, error.status);
  }
  return new ApiRequestError('NETWORK_ERROR', NETWORK_MESSAGE, 0);
}

/** Rotas da conta (`/me`) da `chatApi`, com o ID token no cabeçalho. */
@Injectable({ providedIn: 'root' })
export class AccountApi {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthGateway);
  private readonly url = `${inject(APP_ENVIRONMENT).apiBaseUrl}/me`;

  /** Perfil do ai-chat, ou `null` se a conta ainda não tem `users/{uid}`. */
  async getProfile(): Promise<UserProfile | null> {
    try {
      const body = await firstValueFrom(this.http.get(this.url, { headers: await this.headers() }));
      return userProfileSchema.parse(body);
    } catch (error) {
      const apiError = toApiError(error);
      if (apiError.code === 'PROFILE_NOT_FOUND') return null;
      throw apiError;
    }
  }

  async createProfile(): Promise<UserProfile> {
    try {
      const body = await firstValueFrom(
        this.http.post(this.url, { termsAccepted: true }, { headers: await this.headers() }),
      );
      return userProfileSchema.parse(body);
    } catch (error) {
      throw toApiError(error);
    }
  }

  async deleteAccount(): Promise<void> {
    try {
      await firstValueFrom(this.http.delete(this.url, { headers: await this.headers() }));
    } catch (error) {
      throw toApiError(error);
    }
  }

  private async headers(): Promise<HttpHeaders> {
    return new HttpHeaders({ Authorization: `Bearer ${await this.auth.idToken()}` });
  }
}

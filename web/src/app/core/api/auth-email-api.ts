import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import type { PasswordResetRequest } from '@ai-chat/shared';
import { AuthGateway } from '../auth/auth-gateway';
import { APP_ENVIRONMENT } from '../environment';
import { toApiError } from './account-api';

/**
 * E-mails do Auth pedidos à `chatApi`, que aplica o limite do ai-chat
 * (bloco 6) e pede o envio ao Firebase: nova senha e reenvio da verificação.
 */
@Injectable({ providedIn: 'root' })
export class AuthEmailApi {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthGateway);
  private readonly baseUrl = `${inject(APP_ENVIRONMENT).apiBaseUrl}/auth`;

  /** Resolve igual exista ou não conta com o e-mail. */
  async sendPasswordReset(email: string): Promise<void> {
    const body: PasswordResetRequest = { email };
    await this.post(`${this.baseUrl}/password-reset`, body);
  }

  /** Reenvia para o e-mail do login atual (o do ID token). */
  async sendVerificationEmail(): Promise<void> {
    const headers = new HttpHeaders({ Authorization: `Bearer ${await this.auth.idToken()}` });
    await this.post(`${this.baseUrl}/verification-email`, {}, headers);
  }

  private async post(url: string, body: object, headers?: HttpHeaders): Promise<void> {
    try {
      await firstValueFrom(this.http.post(url, body, headers ? { headers } : {}));
    } catch (error) {
      throw toApiError(error);
    }
  }
}

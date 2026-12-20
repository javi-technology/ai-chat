import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  billingStatusSchema,
  checkoutResponseSchema,
  type BillingStatus,
  type ChangePlanRequest,
  type CheckoutRequest,
  type PortalRequest,
} from '@ai-chat/shared';
import { toApiError } from '../api/account-api';
import { AuthGateway } from '../auth/auth-gateway';
import { APP_ENVIRONMENT } from '../environment';

/** Rotas de cobrança (#10) da `api`, com o ID token no cabeçalho. */
@Injectable({ providedIn: 'root' })
export class BillingApi {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthGateway);
  private readonly url = `${inject(APP_ENVIRONMENT).apiBaseUrl}/billing`;

  status(): Promise<BillingStatus> {
    return this.request('GET', '', undefined, (body) => billingStatusSchema.parse(body));
  }

  /** Abre o checkout da Stripe; devolve a URL para onde a tela redireciona. */
  checkout(request: CheckoutRequest): Promise<string> {
    return this.request(
      'POST',
      '/checkout',
      request,
      (body) => checkoutResponseSchema.parse(body).url,
    );
  }

  /** Troca agendada para a renovação. */
  changePlan(request: ChangePlanRequest): Promise<BillingStatus> {
    return this.request('POST', '/subscription/change', request, (body) =>
      billingStatusSchema.parse(body),
    );
  }

  /** Cancelamento que vale na renovação. */
  cancel(): Promise<BillingStatus> {
    return this.request('POST', '/subscription/cancel', {}, (body) =>
      billingStatusSchema.parse(body),
    );
  }

  resume(): Promise<BillingStatus> {
    return this.request('POST', '/subscription/resume', {}, (body) =>
      billingStatusSchema.parse(body),
    );
  }

  /** Portal da Stripe para trocar o cartão. */
  portal(request: PortalRequest = {}): Promise<string> {
    return this.request(
      'POST',
      '/portal',
      request,
      (body) => checkoutResponseSchema.parse(body).url,
    );
  }

  private async request<T>(
    method: 'GET' | 'POST',
    path: string,
    body: unknown,
    parse: (body: unknown) => T,
  ): Promise<T> {
    try {
      const headers = new HttpHeaders({ Authorization: `Bearer ${await this.auth.idToken()}` });
      const response = await firstValueFrom(
        method === 'GET'
          ? this.http.get(this.url + path, { headers })
          : this.http.post(this.url + path, body, { headers }),
      );
      return parse(response);
    } catch (error) {
      throw toApiError(error);
    }
  }
}

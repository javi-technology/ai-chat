import { HttpClient, HttpHeaders } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { firstValueFrom } from 'rxjs';
import {
  monthlyParametersResponseSchema,
  monthlyReportSchema,
  type MonthlyParameters,
  type MonthlyReport,
} from '@ai-chat/shared';
import { toApiError } from '../api/account-api';
import { AuthGateway } from '../auth/auth-gateway';
import { APP_ENVIRONMENT } from '../environment';

/** Relatório mensal e câmbio e taxas do mês (#135), só para o papel `admin`. */
@Injectable({ providedIn: 'root' })
export class ReportsApi {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthGateway);
  private readonly url = `${inject(APP_ENVIRONMENT).apiBaseUrl}/admin/reports/monthly`;

  report(month: string): Promise<MonthlyReport> {
    return this.request('GET', `/${month}`, undefined, (body) => monthlyReportSchema.parse(body));
  }

  /** Grava os quatro campos do mês; `null` é "sem dado". */
  saveParameters(month: string, parameters: MonthlyParameters): Promise<MonthlyParameters> {
    return this.request(
      'PUT',
      `/${month}/parameters`,
      parameters,
      (body) => monthlyParametersResponseSchema.parse(body).parameters,
    );
  }

  private async request<T>(
    method: 'GET' | 'PUT',
    path: string,
    body: unknown,
    parse: (body: unknown) => T,
  ): Promise<T> {
    try {
      const headers = new HttpHeaders({ Authorization: `Bearer ${await this.auth.idToken()}` });
      const response = await firstValueFrom(
        method === 'GET'
          ? this.http.get(this.url + path, { headers })
          : this.http.put(this.url + path, body, { headers }),
      );
      return parse(response);
    } catch (error) {
      throw toApiError(error);
    }
  }
}

import { Component, InjectionToken, computed, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { ActivatedRoute, RouterLink } from '@angular/router';
import type {
  BillingInterval,
  BillingPlan,
  BillingStatus,
  CheckoutRequest,
  PaidPlanId,
} from '@ai-chat/shared';
import { TOP_UP_MAX_BRL_CENTS, TOP_UP_MIN_BRL_CENTS } from '@ai-chat/shared';
import { ApiRequestError } from '../../core/api/account-api';
import { BillingApi } from '../../core/billing/billing-api';

/** Sai do app para o checkout ou o portal da Stripe; falso nos testes. */
export const REDIRECT = new InjectionToken<(url: string) => void>('REDIRECT', {
  providedIn: 'root',
  factory: () => (url) => {
    window.location.assign(url);
  },
});

const BRL = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const DATE = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo' });
const POINTS = new Intl.NumberFormat('pt-BR');

const ENDED: ReadonlySet<string> = new Set(['canceled', 'incomplete', 'incomplete_expired']);

const INTERVAL_LABEL: Record<BillingInterval, string> = { month: 'mensal', year: 'anual' };

/** Reais digitados ("25", "25,50" ou "25.50") em centavos; `null` se inválido. */
export function parseBrlCents(value: string): number | null {
  const match = /^\s*(\d{1,7})(?:[,.](\d{1,2}))?\s*$/.exec(value);
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
  return cents > 0 ? cents : null;
}

/** Faixa da recarga, como a API confere (#10). */
const reais = (cents: number) => BRL.format(cents / 100).replace(/\s/g, ' ');
const TOP_UP_RANGE = `${reais(TOP_UP_MIN_BRL_CENTS)} a ${reais(TOP_UP_MAX_BRL_CENTS)}`;

const RETURN_MESSAGES: Record<string, string> = {
  'checkout=sucesso': 'Pagamento recebido. Seu plano é atualizado em instantes.',
  'checkout=cancelado': 'Checkout cancelado. Nada foi cobrado.',
  'recarga=sucesso':
    'Pagamento recebido. Os pontos entram assim que a Stripe confirmar (no Pix, pode levar alguns minutos).',
  'recarga=cancelada': 'Recarga cancelada. Nada foi cobrado.',
};

/** Planos, assinatura e recarga avulsa pela Stripe (#10). */
@Component({
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './plans-page.html',
})
export class PlansPage {
  private readonly api = inject(BillingApi);
  private readonly redirect = inject(REDIRECT);
  private readonly query = inject(ActivatedRoute).snapshot.queryParamMap;

  protected readonly status = signal<BillingStatus | null>(null);
  protected readonly interval = signal<BillingInterval>('month');
  protected readonly busy = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly topUpRange = TOP_UP_RANGE;
  protected readonly amount = new FormControl('', { nonNullable: true });
  /**
   * Voltar (#113): origem explícita na URL, não o histórico. Quem chegou pelo
   * menu do chat (`?de=chat`, que o checkout da Stripe devolve no retorno) volta
   * ao chat; link direto ou valor desconhecido, a Minha conta.
   */
  private readonly fromChat = this.query.get('de') === 'chat';
  protected readonly back = this.fromChat
    ? { link: '/', label: 'Voltar ao chat' }
    : { link: '/account', label: 'Voltar para Minha conta' };
  protected readonly notice = Object.entries(RETURN_MESSAGES).find(([key]) => {
    const [name, value] = key.split('=') as [string, string];
    return this.query.get(name) === value;
  })?.[1];

  protected readonly subscription = computed(() => this.status()?.subscription ?? null);
  /**
   * Assinatura que ainda conta: em vigor ou em carência. A incompleta (primeiro
   * pagamento sem concluir) não conta, como no `blocksNewCheckout` da API.
   */
  protected readonly current = computed(() => {
    const sub = this.subscription();
    return sub && !ENDED.has(sub.status) ? sub : null;
  });

  constructor() {
    void this.run(async () => {
      this.status.set(await this.api.status());
    });
  }

  protected price(plan: BillingPlan): string {
    return this.interval() === 'month'
      ? `${BRL.format(plan.priceBrlCents / 100)}/mês`
      : `${BRL.format(plan.annualPriceBrlCents / 100)}/ano`;
  }

  protected points(plan: BillingPlan): string {
    return `${POINTS.format(plan.allowancePoints)} pontos por mês`;
  }

  protected date(iso: string | null): string {
    return iso ? DATE.format(new Date(iso)) : '';
  }

  protected planLabel(planId: PaidPlanId | null): string {
    return this.status()?.plans.find((plan) => plan.planId === planId)?.label ?? '';
  }

  protected intervalLabel(interval: BillingInterval | null): string {
    return interval ? INTERVAL_LABEL[interval] : '';
  }

  protected subscribe(planId: PaidPlanId): Promise<void> {
    return this.checkout({
      kind: 'subscription',
      planId,
      interval: this.interval(),
      requestId: crypto.randomUUID(),
    });
  }

  protected topUp(): Promise<void> {
    const amountBrlCents = parseBrlCents(this.amount.value);
    if (amountBrlCents === null) {
      this.error.set('Digite um valor em reais, como 25 ou 25,50.');
      return Promise.resolve();
    }
    if (amountBrlCents < TOP_UP_MIN_BRL_CENTS || amountBrlCents > TOP_UP_MAX_BRL_CENTS) {
      this.error.set(`A recarga precisa ser de ${TOP_UP_RANGE}.`);
      return Promise.resolve();
    }
    return this.checkout({ kind: 'top_up', amountBrlCents, requestId: crypto.randomUUID() });
  }

  protected changePlan(planId: PaidPlanId): Promise<void> {
    return this.run(async () => {
      this.status.set(await this.api.changePlan({ planId, interval: this.interval() }));
    });
  }

  /** Desfaz a troca agendada: pedir o plano e o período atuais limpa o schedule. */
  protected undoChange(): Promise<void> {
    const sub = this.current();
    if (!sub?.planId || !sub.interval) return Promise.resolve();
    const request = { planId: sub.planId, interval: sub.interval };
    return this.run(async () => {
      this.status.set(await this.api.changePlan(request));
    });
  }

  /** Pagamento em falha: só atualizar o cartão, sem troca de plano. */
  protected failing(status: string): boolean {
    return status === 'past_due' || status === 'unpaid';
  }

  protected cancel(): Promise<void> {
    return this.run(async () => {
      this.status.set(await this.api.cancel());
    });
  }

  protected resume(): Promise<void> {
    return this.run(async () => {
      this.status.set(await this.api.resume());
    });
  }

  protected updateCard(): Promise<void> {
    return this.run(async () => {
      // Origem do chat no retorno do portal também (#113).
      this.redirect(await this.api.portal(this.fromChat ? { origin: 'chat' } : {}));
    });
  }

  /** Leva a origem do chat ao checkout (#113), para o retorno da Stripe manter o Voltar. */
  private checkout(request: CheckoutRequest): Promise<void> {
    const withOrigin: CheckoutRequest = this.fromChat ? { ...request, origin: 'chat' } : request;
    return this.run(async () => {
      this.redirect(await this.api.checkout(withOrigin));
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    this.error.set(null);
    try {
      await action();
    } catch (error) {
      this.error.set(
        error instanceof ApiRequestError
          ? error.message
          : 'Não foi possível concluir agora. Tente de novo.',
      );
    } finally {
      this.busy.set(false);
    }
  }
}

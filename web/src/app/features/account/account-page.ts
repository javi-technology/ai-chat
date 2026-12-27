import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AccountApi, ApiRequestError } from '../../core/api/account-api';
import { AuthGateway, type SignInProvider } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { authErrorMessage } from '../../core/auth/auth-errors';
import { ConfirmDialog } from '../../shared/confirm-dialog/confirm-dialog';
import { readVisibilityHint, writeVisibilityHint } from './visibility-hint';

/** Status da cobrança na tela: `pending` até o `BillingApi` responder. */
export type BillingState = 'pending' | 'enabled' | 'disabled';

/** Chave, por usuário, de se o cartão Assinatura apareceu da última vez (#115). */
const BILLING_CARD_HINT_PREFIX = 'javi-chat.billing-card.';

const PROVIDER_LABELS: Record<SignInProvider, string> = {
  password: 'E-mail e senha',
  'google.com': 'Google',
  other: 'Outro provedor',
};

/**
 * Resposta do status ainda vale: é do pedido mais recente e, se o pedido tinha
 * dono, a sessão atual é dele. Sem dono (Auth carregando), vale para quem vier.
 */
export function isCurrentBillingRequest(
  request: number,
  latestRequest: number,
  owner: string | undefined,
  currentUid: string | undefined,
): boolean {
  return request === latestRequest && (owner === undefined || currentUid === owner);
}

@Component({
  imports: [ConfirmDialog, NgTemplateOutlet, ReactiveFormsModule, RouterLink],
  templateUrl: './account-page.html',
  // A página inteira em `bg-canvas`, com os cartões em `bg-surface` (#115).
  host: { class: 'block min-h-dvh bg-canvas' },
})
export class AccountPage {
  private readonly auth = inject(AuthGateway);
  private readonly api = inject(AccountApi);
  private readonly router = inject(Router);

  protected readonly user = this.auth.user;
  protected readonly dialogOpen = signal(false);
  protected readonly deleting = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly password = new FormControl('', { nonNullable: true });
  /**
   * Cartão Assinatura só com a cobrança ligada (`BILLING_ENABLED`, #10). Em
   * `pending` a tela reserva a altura dele; desligada ou com erro, ele some.
   */
  protected readonly billing = signal<BillingState>('pending');
  /**
   * Em `pending`, reserva a altura do cartão só se ele não sumiu da última vez
   * para este usuário: sem dica (ou sem armazenamento) reserva, como antes.
   */
  protected readonly reserveBillingCard = computed(
    () => readVisibilityHint(BILLING_CARD_HINT_PREFIX, this.user()?.uid) !== 'hidden',
  );
  private readonly billingApi = inject(BillingApi);
  /**
   * Dono do status pedido: `undefined` enquanto o Auth carrega (o primeiro
   * usuário que aparecer herda o pedido), `null` depois de sair.
   */
  private billingOwner: string | null | undefined;
  /** Sobe a cada troca de usuário; resposta de um pedido antigo é descartada. */
  private billingRequest = 0;
  /** Rótulo do login atual, ou `null` sem os dados da conta. */
  protected readonly providerLabel = computed(() => {
    const user = this.user();
    return user ? PROVIDER_LABELS[user.signInProvider] : null;
  });

  /** Só o admin vê o atalho do relatório mensal (#136); a rota e a API conferem de novo. */
  protected readonly isAdmin = signal(false);
  /**
   * Sobe a cada troca de sessão: só a resposta do pedido mais recente vale. O
   * uid não basta, porque na troca A → B → A ele volta a ser o de A.
   */
  private roleRequest = 0;

  constructor() {
    // Papel do token da sessão atual; ao trocar de usuário, o atalho some até
    // o papel do novo chegar.
    effect(() => {
      const uid = this.user()?.uid ?? null;
      untracked(() => {
        const request = ++this.roleRequest;
        this.isAdmin.set(false);
        if (uid === null) return;
        void this.auth
          .staffRole()
          .then((role) => {
            if (request === this.roleRequest) this.isAdmin.set(role === 'admin');
          })
          .catch(() => undefined);
      });
    });
    this.billingOwner = this.user()?.uid;
    this.loadBilling();
    // A página segue o usuário atual (#115): trocou de conta, volta a pending
    // com a dica dela e pede o status de novo; saiu, a cobrança some.
    effect(() => {
      const uid = this.user()?.uid ?? null;
      untracked(() => {
        if (uid === this.billingOwner) return;
        if (this.billingOwner === undefined) {
          // Auth terminou de carregar: o pedido em andamento já é deste usuário.
          if (uid !== null) this.billingOwner = uid;
          return;
        }
        this.billingOwner = uid;
        this.billingRequest += 1;
        if (uid === null) {
          this.billing.set('disabled');
          return;
        }
        this.billing.set('pending');
        this.loadBilling();
      });
    });
  }

  /**
   * Pede o status da cobrança para o dono atual. A resposta só vale se ainda
   * for o pedido mais recente e a sessão for do mesmo dono, conferida na hora:
   * a troca de usuário pode chegar antes do effect que sobe o contador.
   */
  private loadBilling(): void {
    const request = this.billingRequest;
    const owner = this.billingOwner ?? undefined;
    const current = () =>
      isCurrentBillingRequest(request, this.billingRequest, owner, this.user()?.uid);
    this.billingApi
      .status()
      .then((status) => {
        if (!current()) return;
        this.billing.set(status.enabled ? 'enabled' : 'disabled');
        writeVisibilityHint(
          BILLING_CARD_HINT_PREFIX,
          owner ?? this.user()?.uid,
          status.enabled ? 'shown' : 'hidden',
        );
      })
      .catch(() => {
        if (!current()) return;
        // Sem o status, o cartão fica escondido; a conta continua funcionando.
        // Não grava dica: o erro não diz se a cobrança está ligada.
        this.billing.set('disabled');
      });
  }

  protected needsPassword(): boolean {
    return this.user()?.signInProvider === 'password';
  }

  protected openDialog(): void {
    this.error.set(null);
    this.password.setValue('');
    this.dialogOpen.set(true);
  }

  protected closeDialog(): void {
    this.dialogOpen.set(false);
  }

  /** Reautentica pelo provedor do login, exclui na API e encerra a sessão. */
  protected async deleteAccount(): Promise<void> {
    if (this.deleting()) return;
    if (this.needsPassword() && !this.password.value) {
      this.error.set('Digite sua senha para confirmar.');
      return;
    }
    this.deleting.set(true);
    this.error.set(null);
    try {
      if (this.needsPassword()) await this.auth.reauthenticate(this.password.value);
      else await this.auth.reauthenticate();
      await this.api.deleteAccount();
      await this.auth.signOut();
      await this.router.navigateByUrl('/login?deleted=1');
    } catch (error) {
      this.error.set(error instanceof ApiRequestError ? error.message : authErrorMessage(error));
    } finally {
      this.deleting.set(false);
    }
  }

  protected async signOut(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl('/login');
  }
}

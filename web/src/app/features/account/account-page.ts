import { NgTemplateOutlet } from '@angular/common';
import { Component, computed, inject, signal } from '@angular/core';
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
  protected readonly reserveBillingCard =
    readVisibilityHint(BILLING_CARD_HINT_PREFIX, this.user()?.uid) !== 'hidden';
  /** Rótulo do login atual, ou `null` sem os dados da conta. */
  protected readonly providerLabel = computed(() => {
    const user = this.user();
    return user ? PROVIDER_LABELS[user.signInProvider] : null;
  });

  constructor() {
    // Usuário que pediu o status: a resposta só vale para ele (#115). Com o
    // Auth ainda carregando, vale para o primeiro usuário que aparecer.
    const requestedBy = this.user()?.uid;
    const isStale = () => requestedBy !== undefined && this.user()?.uid !== requestedBy;
    inject(BillingApi)
      .status()
      .then((status) => {
        if (isStale()) return;
        this.billing.set(status.enabled ? 'enabled' : 'disabled');
        writeVisibilityHint(
          BILLING_CARD_HINT_PREFIX,
          requestedBy ?? this.user()?.uid,
          status.enabled ? 'shown' : 'hidden',
        );
      })
      .catch(() => {
        if (isStale()) return;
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

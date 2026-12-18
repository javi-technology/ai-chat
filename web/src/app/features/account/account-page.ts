import { Component, inject, signal } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AccountApi, ApiRequestError } from '../../core/api/account-api';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { BillingApi } from '../../core/billing/billing-api';
import { authErrorMessage } from '../../core/auth/auth-errors';
import { ConfirmDialog } from '../../shared/confirm-dialog/confirm-dialog';

@Component({
  imports: [ConfirmDialog, ReactiveFormsModule, RouterLink],
  templateUrl: './account-page.html',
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
  /** Link de planos só com a cobrança ligada (`BILLING_ENABLED`, #10). */
  protected readonly billingEnabled = signal(false);

  constructor() {
    inject(BillingApi)
      .status()
      .then((status) => {
        this.billingEnabled.set(status.enabled);
      })
      .catch(() => {
        // Sem o status, o link fica escondido; a conta continua funcionando.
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

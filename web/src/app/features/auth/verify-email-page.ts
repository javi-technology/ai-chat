import { Component, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { authErrorMessage } from '../../core/auth/auth-errors';

@Component({
  templateUrl: './verify-email-page.html',
})
export class VerifyEmailPage {
  private readonly auth = inject(AuthGateway);
  private readonly router = inject(Router);

  protected readonly user = this.auth.user;
  protected readonly pending = signal(false);
  protected readonly notice = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);

  protected async resend(): Promise<void> {
    await this.run(async () => {
      await this.auth.sendVerificationEmail();
      this.notice.set('Enviamos um novo link.');
    });
  }

  protected async checkVerified(): Promise<void> {
    await this.run(async () => {
      await this.auth.reloadUser();
      if (this.auth.user()?.emailVerified) {
        await this.router.navigateByUrl('/');
        return;
      }
      this.error.set('Seu e-mail ainda não foi confirmado. Abra o link que enviamos.');
    });
  }

  protected async signOut(): Promise<void> {
    await this.auth.signOut();
    await this.router.navigateByUrl('/login');
  }

  private async run(action: () => Promise<void>): Promise<void> {
    if (this.pending()) return;
    this.pending.set(true);
    this.notice.set(null);
    this.error.set(null);
    try {
      await action();
    } catch (error) {
      this.error.set(authErrorMessage(error));
    } finally {
      this.pending.set(false);
    }
  }
}

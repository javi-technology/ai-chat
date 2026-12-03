import { Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { authErrorMessage } from '../../core/auth/auth-errors';

/** Erros que não podem aparecer: revelariam se o e-mail tem conta. */
const SILENT_CODES = new Set(['auth/user-not-found', 'auth/invalid-email']);

@Component({
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './forgot-password-page.html',
})
export class ForgotPasswordPage {
  private readonly auth = inject(AuthGateway);

  protected readonly form = new FormGroup({
    email: new FormControl('', { nonNullable: true }),
  });
  protected readonly pending = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async submit(): Promise<void> {
    if (this.pending()) return;
    this.pending.set(true);
    this.sent.set(false);
    this.error.set(null);
    try {
      await this.auth.sendPasswordReset(this.form.controls.email.value.trim());
      this.sent.set(true);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      if (typeof code === 'string' && SILENT_CODES.has(code)) this.sent.set(true);
      else this.error.set(authErrorMessage(error));
    } finally {
      this.pending.set(false);
    }
  }
}

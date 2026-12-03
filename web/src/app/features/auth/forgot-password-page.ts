import { Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { AuthEmailApi } from '../../core/api/auth-email-api';
import { apiErrorMessage } from '../../core/api/api-error-message';

@Component({
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './forgot-password-page.html',
})
export class ForgotPasswordPage {
  private readonly api = inject(AuthEmailApi);

  protected readonly form = new FormGroup({
    email: new FormControl('', { nonNullable: true }),
  });
  protected readonly pending = signal(false);
  protected readonly sent = signal(false);
  protected readonly error = signal<string | null>(null);

  /** A `chatApi` responde igual exista ou não conta com o e-mail. */
  protected async submit(): Promise<void> {
    if (this.pending()) return;
    this.pending.set(true);
    this.sent.set(false);
    this.error.set(null);
    try {
      await this.api.sendPasswordReset(this.form.controls.email.value.trim());
      this.sent.set(true);
    } catch (error) {
      this.error.set(apiErrorMessage(error));
    } finally {
      this.pending.set(false);
    }
  }
}

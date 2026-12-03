import { Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { authErrorMessage } from '../../core/auth/auth-errors';
import { TermsAcceptance } from '../../core/auth/terms-acceptance';

export const TERMS_REQUIRED_MESSAGE =
  'Aceite os termos de uso e a política de privacidade para continuar.';

@Component({
  imports: [ReactiveFormsModule, RouterLink],
  templateUrl: './signup-page.html',
})
export class SignupPage {
  private readonly auth = inject(AuthGateway);
  private readonly terms = inject(TermsAcceptance);
  private readonly router = inject(Router);

  protected readonly form = new FormGroup({
    email: new FormControl('', { nonNullable: true }),
    password: new FormControl('', { nonNullable: true }),
    terms: new FormControl(false, { nonNullable: true }),
  });
  protected readonly pending = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async submit(): Promise<void> {
    if (this.pending()) return;
    const { email, password, terms } = this.form.getRawValue();
    if (!terms) {
      this.error.set(TERMS_REQUIRED_MESSAGE);
      return;
    }
    this.pending.set(true);
    this.error.set(null);
    try {
      const uid = await this.auth.signUp(email.trim(), password);
      // O perfil só nasce depois da verificação; o aceite fica guardado até lá.
      this.terms.markPending(uid);
      await this.router.navigateByUrl('/verify-email');
    } catch (error) {
      this.error.set(authErrorMessage(error));
    } finally {
      this.pending.set(false);
    }
  }
}

import { Component, inject, signal } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AccountApi, ApiRequestError } from '../../core/api/account-api';
import { TERMS_REQUIRED_MESSAGE } from './signup-page';

/**
 * Aceite dos termos para quem chega sem o aceite do cadastro neste
 * navegador, inclusive conta criada em outro app do projeto (ADR 0001).
 */
@Component({
  imports: [ReactiveFormsModule],
  templateUrl: './complete-signup-page.html',
})
export class CompleteSignupPage {
  private readonly api = inject(AccountApi);
  private readonly router = inject(Router);

  protected readonly form = new FormGroup({
    terms: new FormControl(false, { nonNullable: true }),
  });
  protected readonly pending = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async submit(): Promise<void> {
    if (this.pending()) return;
    if (!this.form.controls.terms.value) {
      this.error.set(TERMS_REQUIRED_MESSAGE);
      return;
    }
    this.pending.set(true);
    this.error.set(null);
    try {
      await this.api.createProfile();
      await this.router.navigateByUrl('/');
    } catch (error) {
      this.error.set(
        error instanceof ApiRequestError
          ? error.message
          : 'Não foi possível concluir. Tente de novo.',
      );
    } finally {
      this.pending.set(false);
    }
  }
}

import { Component, ElementRef, inject, signal, viewChild } from '@angular/core';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { authErrorMessage } from '../../core/auth/auth-errors';
import { normalizeBrazilianPhone } from '../../core/auth/phone';

/**
 * Vincula o celular ao login por SMS (Firebase Auth Phone). Exigido no plano
 * Free: o Firebase só deixa um telefone por usuário (regra contra múltiplas
 * contas, bloco 6).
 */
@Component({
  imports: [ReactiveFormsModule],
  templateUrl: './verify-phone-page.html',
})
export class VerifyPhonePage {
  private readonly auth = inject(AuthGateway);
  private readonly router = inject(Router);
  private readonly recaptcha = viewChild.required<ElementRef<HTMLElement>>('recaptcha');

  protected readonly phoneForm = new FormGroup({
    phone: new FormControl('', { nonNullable: true }),
  });
  protected readonly codeForm = new FormGroup({
    code: new FormControl('', { nonNullable: true }),
  });
  protected readonly codeSent = signal(false);
  protected readonly pending = signal(false);
  protected readonly error = signal<string | null>(null);

  protected async sendCode(): Promise<void> {
    if (this.pending()) return;
    const phone = normalizeBrazilianPhone(this.phoneForm.controls.phone.value);
    if (!phone) {
      this.error.set('Celular inválido. Informe DDD e número.');
      return;
    }
    await this.run(async () => {
      await this.auth.sendPhoneCode(phone, this.recaptcha().nativeElement);
      this.codeSent.set(true);
    });
  }

  protected async confirm(): Promise<void> {
    if (this.pending()) return;
    await this.run(async () => {
      await this.auth.confirmPhoneCode(this.codeForm.controls.code.value.trim());
      await this.router.navigateByUrl('/');
    });
  }

  private async run(action: () => Promise<void>): Promise<void> {
    this.pending.set(true);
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

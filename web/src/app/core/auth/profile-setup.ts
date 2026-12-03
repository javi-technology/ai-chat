import { Injectable, inject } from '@angular/core';
import { AccountApi } from '../api/account-api';
import { TermsAcceptance } from './terms-acceptance';

export type ProfileState = 'ready' | 'needs-terms';

/**
 * Garante o perfil `users/{uid}` depois do e-mail verificado: usa o aceite
 * feito no cadastro ou pede o aceite (conta vinda de outro app do projeto).
 */
@Injectable({ providedIn: 'root' })
export class ProfileSetup {
  private readonly api = inject(AccountApi);
  private readonly terms = inject(TermsAcceptance);

  async ensure(uid: string): Promise<ProfileState> {
    if (await this.api.getProfile()) return 'ready';
    if (!this.terms.isPending(uid)) return 'needs-terms';
    await this.api.createProfile();
    this.terms.clear(uid);
    return 'ready';
  }
}

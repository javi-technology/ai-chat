import { Injectable, inject } from '@angular/core';
import { AccountApi } from '../api/account-api';
import type { SessionUser } from './auth-gateway';
import { TermsAcceptance } from './terms-acceptance';

export type ProfileState = 'ready' | 'needs-terms' | 'needs-phone';

/**
 * Garante o perfil `users/{uid}` depois do e-mail verificado: usa o aceite
 * feito no cadastro ou pede o aceite (conta vinda de outro app do projeto).
 * No plano Free, pede também o celular vinculado ao login (bloco 6).
 */
@Injectable({ providedIn: 'root' })
export class ProfileSetup {
  private readonly api = inject(AccountApi);
  private readonly terms = inject(TermsAcceptance);

  async ensure(user: SessionUser): Promise<ProfileState> {
    let profile = await this.api.getProfile();
    if (!profile) {
      if (!this.terms.isPending(user.uid)) return 'needs-terms';
      profile = await this.api.createProfile();
      this.terms.clear(user.uid);
    }
    return profile.planId === 'free' && !user.phoneNumber ? 'needs-phone' : 'ready';
  }
}

import { Component, inject, signal, type OnInit } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { ProfileSetup } from '../../core/auth/profile-setup';

type HomeState = 'loading' | 'ready' | 'failed';

/** Início do app (o chat entra na #9). Garante o perfil antes de liberar. */
@Component({
  imports: [RouterLink],
  templateUrl: './home-page.html',
})
export class HomePage implements OnInit {
  private readonly auth = inject(AuthGateway);
  private readonly profile = inject(ProfileSetup);
  private readonly router = inject(Router);

  protected readonly state = signal<HomeState>('loading');

  ngOnInit(): void {
    void this.load();
  }

  protected async load(): Promise<void> {
    const user = this.auth.user();
    if (!user) return;
    this.state.set('loading');
    try {
      const state = await this.profile.ensure(user);
      if (state !== 'ready') {
        await this.router.navigateByUrl(
          state === 'needs-terms' ? '/complete-signup' : '/verify-phone',
        );
        return;
      }
      this.state.set('ready');
    } catch {
      this.state.set('failed');
    }
  }
}

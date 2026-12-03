import type { Route } from '@angular/router';
import { guestGuard, signedInGuard, verifiedGuard } from './core/routing/guards';
import { routes } from './app.routes';

function route(path: string): Route {
  const found = routes.find((r) => r.path === path);
  if (!found) throw new Error(`rota ${path} não encontrada`);
  return found;
}

describe('routes', () => {
  it.each(['', 'account', 'complete-signup', 'verify-phone'])(
    'protege %s com e-mail verificado',
    (path) => {
      expect(route(path).canActivate).toEqual([verifiedGuard]);
    },
  );

  it('deixa a verificação de e-mail para quem tem sessão', () => {
    expect(route('verify-email').canActivate).toEqual([signedInGuard]);
  });

  it.each(['login', 'signup', 'forgot-password'])('deixa %s para quem não entrou', (path) => {
    expect(route(path).canActivate).toEqual([guestGuard]);
  });

  it('manda rota desconhecida para o início', () => {
    expect(route('**').redirectTo).toBe('');
  });
});

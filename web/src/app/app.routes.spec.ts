import type { Route } from '@angular/router';
import { adminGuard, guestGuard, signedInGuard, verifiedGuard } from './core/routing/guards';
import { routes } from './app.routes';

function route(path: string): Route {
  const found = routes.find((r) => r.path === path);
  if (!found) throw new Error(`rota ${path} não encontrada`);
  return found;
}

describe('routes', () => {
  it.each(['', 'account', 'planos', 'complete-signup', 'verify-phone'])(
    'protege %s com e-mail verificado',
    (path) => {
      expect(route(path).canActivate).toEqual([verifiedGuard]);
    },
  );

  it('deixa o relatório mensal só para o admin (#136)', () => {
    expect(route('admin/relatorio-mensal').canActivate).toEqual([adminGuard]);
  });

  it('deixa a verificação de e-mail para quem tem sessão', () => {
    expect(route('verify-email').canActivate).toEqual([signedInGuard]);
  });

  it.each(['login', 'signup', 'forgot-password'])('deixa %s para quem não entrou', (path) => {
    expect(route(path).canActivate).toEqual([guestGuard]);
  });

  it.each([
    ['', 'javi-chat'],
    ['account', 'Minha conta · javi-chat'],
    ['planos', 'Planos e pagamento · javi-chat'],
    ['admin/relatorio-mensal', 'Relatório mensal · javi-chat'],
    ['complete-signup', 'Concluir cadastro · javi-chat'],
    ['verify-phone', 'Confirme seu celular · javi-chat'],
    ['verify-email', 'Confirme seu e-mail · javi-chat'],
    ['login', 'Entrar · javi-chat'],
    ['signup', 'Criar conta · javi-chat'],
    ['forgot-password', 'Recuperar senha · javi-chat'],
  ])('mostra o nome do produto no título da aba de %s', (path, title) => {
    expect(route(path).title).toBe(title);
  });

  it('manda rota desconhecida para o início', () => {
    expect(route('**').redirectTo).toBe('');
  });
});

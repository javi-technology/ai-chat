import type { Routes } from '@angular/router';
import { adminGuard, guestGuard, signedInGuard, verifiedGuard } from './core/routing/guards';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./features/home/home-page').then((m) => m.HomePage),
    canActivate: [verifiedGuard],
    title: 'javi-chat',
  },
  {
    path: 'account',
    loadComponent: () => import('./features/account/account-page').then((m) => m.AccountPage),
    canActivate: [verifiedGuard],
    title: 'Minha conta · javi-chat',
  },
  {
    path: 'planos',
    loadComponent: () => import('./features/plans/plans-page').then((m) => m.PlansPage),
    canActivate: [verifiedGuard],
    title: 'Planos e pagamento · javi-chat',
  },
  {
    path: 'admin/relatorio-mensal',
    loadComponent: () =>
      import('./features/admin/monthly-report-page').then((m) => m.MonthlyReportPage),
    canActivate: [adminGuard],
    title: 'Relatório mensal · javi-chat',
  },
  {
    path: 'complete-signup',
    loadComponent: () =>
      import('./features/auth/complete-signup-page').then((m) => m.CompleteSignupPage),
    canActivate: [verifiedGuard],
    title: 'Concluir cadastro · javi-chat',
  },
  {
    path: 'verify-phone',
    loadComponent: () => import('./features/auth/verify-phone-page').then((m) => m.VerifyPhonePage),
    canActivate: [verifiedGuard],
    title: 'Confirme seu celular · javi-chat',
  },
  {
    path: 'verify-email',
    loadComponent: () => import('./features/auth/verify-email-page').then((m) => m.VerifyEmailPage),
    canActivate: [signedInGuard],
    title: 'Confirme seu e-mail · javi-chat',
  },
  {
    path: 'login',
    loadComponent: () => import('./features/auth/login-page').then((m) => m.LoginPage),
    canActivate: [guestGuard],
    title: 'Entrar · javi-chat',
  },
  {
    path: 'signup',
    loadComponent: () => import('./features/auth/signup-page').then((m) => m.SignupPage),
    canActivate: [guestGuard],
    title: 'Criar conta · javi-chat',
  },
  {
    path: 'forgot-password',
    loadComponent: () =>
      import('./features/auth/forgot-password-page').then((m) => m.ForgotPasswordPage),
    canActivate: [guestGuard],
    title: 'Recuperar senha · javi-chat',
  },
  { path: '**', redirectTo: '' },
];

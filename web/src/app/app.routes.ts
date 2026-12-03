import type { Routes } from '@angular/router';
import { guestGuard, signedInGuard, verifiedGuard } from './core/routing/guards';

export const routes: Routes = [
  {
    path: '',
    loadComponent: () => import('./features/home/home-page').then((m) => m.HomePage),
    canActivate: [verifiedGuard],
    title: 'ai-chat',
  },
  {
    path: 'account',
    loadComponent: () => import('./features/account/account-page').then((m) => m.AccountPage),
    canActivate: [verifiedGuard],
    title: 'Minha conta · ai-chat',
  },
  {
    path: 'complete-signup',
    loadComponent: () =>
      import('./features/auth/complete-signup-page').then((m) => m.CompleteSignupPage),
    canActivate: [verifiedGuard],
    title: 'Concluir cadastro · ai-chat',
  },
  {
    path: 'verify-phone',
    loadComponent: () => import('./features/auth/verify-phone-page').then((m) => m.VerifyPhonePage),
    canActivate: [verifiedGuard],
    title: 'Confirme seu celular · ai-chat',
  },
  {
    path: 'verify-email',
    loadComponent: () => import('./features/auth/verify-email-page').then((m) => m.VerifyEmailPage),
    canActivate: [signedInGuard],
    title: 'Confirme seu e-mail · ai-chat',
  },
  {
    path: 'login',
    loadComponent: () => import('./features/auth/login-page').then((m) => m.LoginPage),
    canActivate: [guestGuard],
    title: 'Entrar · ai-chat',
  },
  {
    path: 'signup',
    loadComponent: () => import('./features/auth/signup-page').then((m) => m.SignupPage),
    canActivate: [guestGuard],
    title: 'Criar conta · ai-chat',
  },
  {
    path: 'forgot-password',
    loadComponent: () =>
      import('./features/auth/forgot-password-page').then((m) => m.ForgotPasswordPage),
    canActivate: [guestGuard],
    title: 'Recuperar senha · ai-chat',
  },
  { path: '**', redirectTo: '' },
];

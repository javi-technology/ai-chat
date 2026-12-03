import { Injectable } from '@angular/core';

const KEY_PREFIX = 'ai-chat.terms-accepted.';

/**
 * Lembra, neste navegador, que o usuário aceitou os termos no cadastro. O
 * perfil (`POST /me`) só pode ser criado depois da verificação do e-mail;
 * sem a marca (outro aparelho, conta de outro app), o app pede o aceite de
 * novo. Armazenamento indisponível conta como "sem aceite pendente".
 */
@Injectable({ providedIn: 'root' })
export class TermsAcceptance {
  markPending(uid: string): void {
    try {
      localStorage.setItem(KEY_PREFIX + uid, '1');
    } catch {
      // Sem armazenamento: o aceite é pedido de novo depois da verificação.
    }
  }

  isPending(uid: string): boolean {
    try {
      return localStorage.getItem(KEY_PREFIX + uid) === '1';
    } catch {
      return false;
    }
  }

  clear(uid: string): void {
    try {
      localStorage.removeItem(KEY_PREFIX + uid);
    } catch {
      // Nada a limpar.
    }
  }
}

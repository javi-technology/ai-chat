import type { Firestore } from 'firebase-admin/firestore';

/**
 * Marcador de exclusão em andamento, sem dado pessoal além do uid. Nasce na
 * mesma transação que apaga perfil e carteira e só some quando as conversas
 * foram apagadas; enquanto existir, o recadastro e o chat são recusados.
 */
export function accountDeletionRef(db: Firestore, uid: string) {
  return db.doc(`accountDeletions/${uid}`);
}

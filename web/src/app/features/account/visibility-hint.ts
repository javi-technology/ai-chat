/**
 * Dica, por usuário e neste aparelho, de se um bloco carregado depois apareceu
 * na última visita: com ela a tela só reserva a altura de quem costuma vê-lo.
 * Mesmo padrão do botão do plano no chat (#113); unificar depois do merge dos dois.
 */
export type VisibilityHint = 'shown' | 'hidden';

/** Armazenamento indisponível ou valor estranho contam como "sem dica". */
export function readVisibilityHint(prefix: string, uid: string | undefined): VisibilityHint | null {
  if (!uid) return null;
  try {
    const value = localStorage.getItem(prefix + uid);
    return value === 'shown' || value === 'hidden' ? value : null;
  } catch {
    return null;
  }
}

export function writeVisibilityHint(
  prefix: string,
  uid: string | undefined,
  value: VisibilityHint,
): void {
  if (!uid) return;
  try {
    localStorage.setItem(prefix + uid, value);
  } catch {
    // Sem armazenamento: a próxima visita reserva a altura de novo.
  }
}

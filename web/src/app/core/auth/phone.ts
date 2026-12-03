/**
 * Celular brasileiro em E.164 (`+55DDNNNNNNNNN`), aceitando o que a pessoa
 * digitaria: com ou sem `+55`, parênteses, espaços e hífen. `null` quando não
 * dá para ter certeza do número (sem DDD ou de outro país).
 */
export function normalizeBrazilianPhone(input: string): string | null {
  const trimmed = input.trim();
  if (trimmed.startsWith('+') && !trimmed.startsWith('+55')) return null;
  let digits = trimmed.replace(/\D/g, '');
  if (digits.startsWith('55') && (digits.length === 12 || digits.length === 13)) {
    digits = digits.slice(2);
  }
  if (!/^[1-9]{2}\d{8,9}$/.test(digits)) return null;
  return `+55${digits}`;
}

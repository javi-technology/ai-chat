import { Timestamp } from 'firebase-admin/firestore';
import { saoPauloDate } from '../billing/period';
import { dayStart, monthRange } from './month';

/**
 * Intervalo das datas que o relatório aceita (#135), com as pontas. O teto é
 * fixo, no fim do último mês do `reportMonthSchema` (`20AA`) em São Paulo: toda
 * data aceita cabe num mês, e somar as 12 parcelas do anual nunca passa do
 * limite do `Date`.
 */
const EARLIEST_INSTANT_MS = 0;
const LATEST_INSTANT_MS = monthRange('2099-12').endMs - 1;

/** Como o campo é gravado: milissegundos ou `Timestamp`. */
type StoredInstant = 'number' | 'timestamp';

/**
 * Único leitor de data do relatório: milissegundos inteiros no intervalo aceito.
 * Todo o resto (ausente, `NaN`, infinito, fração, tipo diferente do gravado) é
 * `null`, e nenhuma conta de data é feita com ele.
 */
export function instantOrNull(value: unknown, storedAs: StoredInstant): number | null {
  let ms = value;
  if (storedAs === 'timestamp') ms = value instanceof Timestamp ? value.toMillis() : null;
  return typeof ms === 'number' &&
    Number.isSafeInteger(ms) &&
    ms >= EARLIEST_INSTANT_MS &&
    ms <= LATEST_INSTANT_MS
    ? ms
    : null;
}

/** Dia (`AAAA-MM-DD`) no id `{dia}_{plano}` do total do classificador; `null` se não existe. */
export function classifierDay(id: string): string | null {
  const day = /^(\d{4}-\d{2}-\d{2})_/.exec(id)?.[1];
  if (day === undefined) return null;
  const startMs = instantOrNull(dayStart(day), 'number');
  // Dia inexistente (30/02) rola para outro.
  return startMs !== null && saoPauloDate(startMs) === day ? day : null;
}

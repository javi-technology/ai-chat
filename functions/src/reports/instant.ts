import { Timestamp } from 'firebase-admin/firestore';
import { saoPauloDate } from '../billing/period';
import { dayStart, monthRange } from './month';

/**
 * Intervalo `[0, END_MS)` das datas que o relatório aceita (#135). O fim é fixo,
 * o do último mês do `reportMonthSchema` (`20AA`) em São Paulo, e cai num segundo
 * inteiro: toda data aceita cabe num mês, e somar as 12 parcelas do anual nunca
 * passa do limite do `Date`.
 */
const END_MS = monthRange('2099-12').endMs;

/** Como o campo é gravado: milissegundos ou `Timestamp`. */
type StoredInstant = 'number' | 'timestamp';

/**
 * Único leitor de data do relatório: milissegundos inteiros no intervalo aceito.
 * Todo o resto (ausente, `NaN`, infinito, fração, tipo diferente do gravado) é
 * `null`, e nenhuma conta de data é feita com ele.
 */
export function instantOrNull(value: unknown, storedAs: StoredInstant): number | null {
  if (storedAs === 'timestamp') {
    // Comparado em segundos, antes da conversão: os nanossegundos não mudam o intervalo.
    return value instanceof Timestamp && value.seconds >= 0 && value.seconds < END_MS / 1000
      ? value.toMillis()
      : null;
  }
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < END_MS
    ? value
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

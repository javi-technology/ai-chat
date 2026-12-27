import { Timestamp } from 'firebase-admin/firestore';
import { saoPauloDate } from '../billing/period';
import { dayStart } from './month';

/**
 * Intervalo das datas que o relatório aceita (#135), com as pontas. O teto é
 * fixo e cobre todo mês do `reportMonthSchema` (`20AA`): dentro dele, somar as
 * 12 parcelas do anual nunca passa do limite do `Date`.
 */
export const EARLIEST_INSTANT_MS = 0;
export const LATEST_INSTANT_MS = Date.UTC(2100, 0, 1);

/**
 * Único leitor de data do relatório: milissegundos de um inteiro ou `Timestamp`
 * no intervalo aceito. Todo o resto (ausente, `NaN`, infinito, fração, outro
 * tipo) é `null`, e nenhuma conta de data é feita com ele.
 */
export function instantOrNull(value: unknown): number | null {
  const ms = value instanceof Timestamp ? value.toMillis() : value;
  return typeof ms === 'number' &&
    Number.isSafeInteger(ms) &&
    ms >= EARLIEST_INSTANT_MS &&
    ms <= LATEST_INSTANT_MS
    ? ms
    : null;
}

/** Data gravada, mas ilegível; ausente ou `null` é só falta de dado. */
export function isBadInstant(value: unknown): boolean {
  return value !== undefined && value !== null && instantOrNull(value) === null;
}

/** Dia (`AAAA-MM-DD`) no id `{dia}_{plano}` do total do classificador; `null` se não existe. */
export function classifierDay(id: string): string | null {
  const day = /^(\d{4}-\d{2}-\d{2})_/.exec(id)?.[1];
  if (day === undefined) return null;
  const startMs = instantOrNull(dayStart(day));
  // Dia inexistente (30/02) rola para outro.
  return startMs !== null && saoPauloDate(startMs) === day ? day : null;
}

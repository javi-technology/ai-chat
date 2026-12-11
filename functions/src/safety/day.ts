/** Decisão do dono (#57): os tetos e contadores diários viram à meia-noite de Brasília. */
export const SAFETY_TIME_ZONE = 'America/Sao_Paulo';

const DAY_MS = 86_400_000;

const PARTS = new Intl.DateTimeFormat('en-CA', {
  timeZone: SAFETY_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

export interface SafetyDay {
  /** `YYYY-MM-DD` no fuso de Brasília. */
  key: string;
  resetsAt: Date;
  secondsUntilReset: number;
}

/**
 * Dia do fuso de Brasília em que `now` cai e quando ele termina. O fim é
 * calculado pelo deslocamento do momento (Brasília não tem horário de verão
 * desde 2019; se voltar a ter, o dia da troca dura 23 ou 25 h e o reset
 * erra em até uma hora nesse dia).
 */
export function safetyDay(now: Date): SafetyDay {
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(PARTS.formatToParts(now).find((p) => p.type === type)?.value);
  const [year, month, day] = [part('year'), part('month'), part('day')];
  const key = `${String(year)}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const localAsUtc = Date.UTC(year, month - 1, day, part('hour'), part('minute'), part('second'));
  const offsetMs = localAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  const localMidnight = Date.UTC(year, month - 1, day);
  const resetsAt = new Date(localMidnight + DAY_MS - offsetMs);
  return {
    key,
    resetsAt,
    secondsUntilReset: Math.max(1, Math.ceil((resetsAt.getTime() - now.getTime()) / 1000)),
  };
}

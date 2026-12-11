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
  const parts = Object.fromEntries(
    PARTS.formatToParts(now).map(({ type, value }) => [type, Number(value)]),
  ) as Record<string, number>;
  const pad = (n: number | undefined) => String(n).padStart(2, '0');
  const key = `${parts['year']}-${pad(parts['month'])}-${pad(parts['day'])}`;
  const localAsUtc = Date.UTC(
    parts['year'] ?? 0,
    (parts['month'] ?? 1) - 1,
    parts['day'] ?? 1,
    parts['hour'],
    parts['minute'],
    parts['second'],
  );
  const offsetMs = localAsUtc - Math.floor(now.getTime() / 1000) * 1000;
  const localMidnight = Date.UTC(parts['year'] ?? 0, (parts['month'] ?? 1) - 1, parts['day'] ?? 1);
  const resetsAt = new Date(localMidnight + DAY_MS - offsetMs);
  return {
    key,
    resetsAt,
    secondsUntilReset: Math.max(1, Math.ceil((resetsAt.getTime() - now.getTime()) / 1000)),
  };
}

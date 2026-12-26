import { saoPauloDate, saoPauloOffsetMinutes } from '../billing/period';

/** Meia-noite de America/Sao_Paulo do dia `AAAA-MM-DD`. */
export function dayStart(day: string): number {
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  return localMidnight(year, month - 1, date);
}

function localMidnight(year: number, monthIndex: number, date: number): number {
  const utc = Date.UTC(year, monthIndex, date);
  return utc - saoPauloOffsetMinutes(utc) * 60_000;
}

/** Início (incluído) e fim (excluído) do mês `AAAA-MM` em America/Sao_Paulo. */
export function monthRange(month: string): { startMs: number; endMs: number } {
  const [year, number] = month.split('-').map(Number) as [number, number];
  return { startMs: localMidnight(year, number - 1, 1), endMs: localMidnight(year, number, 1) };
}

/** Mês `AAAA-MM` do instante em America/Sao_Paulo. */
export function monthOf(ms: number): string {
  return saoPauloDate(ms).slice(0, 7);
}

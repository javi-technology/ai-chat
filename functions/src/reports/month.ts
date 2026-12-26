import { saoPauloDate, saoPauloOffsetMinutes } from '../billing/period';

/** Início (incluído) e fim (excluído) do mês `AAAA-MM` em America/Sao_Paulo. */
export function monthRange(month: string): { startMs: number; endMs: number } {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const localMidnight = (monthIndex: number) => {
    const utc = Date.UTC(year, monthIndex, 1);
    return utc - saoPauloOffsetMinutes(utc) * 60_000;
  };
  return { startMs: localMidnight(number - 1), endMs: localMidnight(number) };
}

/** Mês `AAAA-MM` do instante em America/Sao_Paulo. */
export function monthOf(ms: number): string {
  return saoPauloDate(ms).slice(0, 7);
}

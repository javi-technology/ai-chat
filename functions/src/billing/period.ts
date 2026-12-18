import type { PlanId } from '@ai-chat/shared';

const SAO_PAULO_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/** Dia civil (`AAAA-MM-DD`) do instante em America/Sao_Paulo. */
export function saoPauloDate(ms: number): string {
  return SAO_PAULO_DATE.format(ms);
}

/**
 * Período da franquia (bloco 2): diária no Free (`AAAA-MM-DD`) e mensal nos
 * pagos (`AAAA-MM`, mês civil até existir gateway), sempre em
 * America/Sao_Paulo. Vira o id `allowance-<período>_allowance` no ledger.
 */
export function allowancePeriodId(planId: PlanId, now: Date): string {
  const day = saoPauloDate(now.getTime());
  return planId === 'free' ? day : day.slice(0, 7);
}

const SAO_PAULO_OFFSET = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Sao_Paulo',
  timeZoneName: 'longOffset',
});

/** Deslocamento de America/Sao_Paulo no instante, em minutos (ex.: -180). */
export function saoPauloOffsetMinutes(ms: number): number {
  const name = SAO_PAULO_OFFSET.formatToParts(ms).find((p) => p.type === 'timeZoneName')?.value;
  const match = /GMT([+-])(\d{2}):(\d{2})/.exec(name ?? '');
  if (!match) return 0;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return match[1] === '-' ? -minutes : minutes;
}

/**
 * Início do dia seguinte em America/Sao_Paulo: fim da validade da franquia
 * diária do Free (#91).
 */
export function nextSaoPauloDayStart(ms: number): number {
  const [year, month, day] = SAO_PAULO_DATE.format(ms).split('-').map(Number) as [
    number,
    number,
    number,
  ];
  const midnightUtc = Date.UTC(year, month - 1, day + 1);
  return midnightUtc - saoPauloOffsetMinutes(midnightUtc) * 60_000;
}

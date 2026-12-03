import type { PlanId } from '@ai-chat/shared';

const SAO_PAULO_DATE = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Sao_Paulo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

/**
 * Período da franquia (bloco 2): diária no Free (`AAAA-MM-DD`) e mensal nos
 * pagos (`AAAA-MM`, mês civil até existir gateway), sempre em
 * America/Sao_Paulo. Vira o id `allowance-<período>_allowance` no ledger.
 */
export function allowancePeriodId(planId: PlanId, now: Date): string {
  const day = SAO_PAULO_DATE.format(now);
  return planId === 'free' ? day : day.slice(0, 7);
}

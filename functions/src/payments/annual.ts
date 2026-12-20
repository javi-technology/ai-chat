import { addMonths } from '../billing/lots';
import type { PaidPlanId } from './entitlement';

/**
 * Ciclo anual pago (#10), gravado em `billingAccounts/{uid}.annualCycle` no
 * `invoice.paid`. A franquia do anual é concedida mês a mês durante os 12
 * meses: o primeiro mês no `invoice.paid`, os outros na revisão horária.
 */
export interface AnnualCycle {
  subscriptionId: string;
  /** Fatura e evento que pagaram o ciclo: rastro dos pacotes dos 12 meses. */
  invoiceId: string;
  eventId: string;
  planId: PaidPlanId;
  periodStartMs: number;
  periodEndMs: number;
}

/** Inícios dos meses do ciclo (no calendário de São Paulo), antes do fim do ciclo. */
export function annualMonthStarts(cycle: AnnualCycle): number[] {
  const starts: number[] = [];
  for (let k = 0; k < 12; k += 1) {
    const start = addMonths(cycle.periodStartMs, k);
    if (start >= cycle.periodEndMs) break;
    starts.push(start);
  }
  return starts;
}

/** Início do mês vigente do ciclo; `null` antes do início ou depois do fim. */
export function currentAnnualMonth(cycle: AnnualCycle, nowMs: number): number | null {
  if (nowMs >= cycle.periodEndMs) return null;
  const reached = annualMonthStarts(cycle).filter((start) => start <= nowMs);
  return reached.at(-1) ?? null;
}

/** Início do próximo mês do ciclo; `null` no último mês. */
export function nextAnnualMonth(cycle: AnnualCycle, nowMs: number): number | null {
  return annualMonthStarts(cycle).find((start) => start > nowMs) ?? null;
}

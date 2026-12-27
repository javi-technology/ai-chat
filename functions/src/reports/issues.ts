import { logger } from 'firebase-functions';
import {
  reportWarningCodeSchema,
  type ReportWarning,
  type ReportWarningCode,
} from '@ai-chat/shared';

/** Tetos por registro: acima deles o valor é ilegível, não um gasto ou pagamento real. */
export const MAX_COST_NANO_USD = 1_000_000_000_000;
export const MAX_PAYMENT_BRL_CENTS = 100_000_000;

/** Inteiro não negativo até `max`; qualquer outra coisa, inclusive ausente, é `null`. */
export function amountOrNull(value: unknown, max: number): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max
    ? value
    : null;
}

/** Junta os avisos do relatório, com quantos registros causaram cada um. */
export class ReportIssues {
  private readonly counts = new Map<ReportWarningCode, number | null>();

  /** Aviso do mês inteiro, sem contagem. */
  flag(code: ReportWarningCode): void {
    this.counts.set(code, null);
  }

  add(code: ReportWarningCode, records = 1): void {
    if (records > 0) this.counts.set(code, (this.counts.get(code) ?? 0) + records);
  }

  /** Registro fora do contrato: conta no aviso, e o log leva só o id dele. */
  malformed(code: ReportWarningCode, collection: string, documentId: string): void {
    this.add(code);
    logger.error('reports.invalid_document', { collection, documentId });
  }

  /** Na ordem do contrato. */
  warnings(): ReportWarning[] {
    return reportWarningCodeSchema.options.flatMap((code) => {
      const count = this.counts.get(code);
      return count === undefined ? [] : [{ code, count }];
    });
  }
}

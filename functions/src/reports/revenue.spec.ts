import type { StripePayment } from '../payments/charges';
import { recognizedInMonth } from './revenue';

const at = (iso: string) => Date.parse(iso);

function payment(change: Partial<StripePayment> = {}): StripePayment {
  return {
    uid: 'u',
    kind: 'subscription',
    objectId: 'in_1',
    subscriptionId: 'sub_1',
    planId: 'plus',
    interval: 'month',
    periodStartMs: at('2026-12-20T15:00:00Z'),
    periodEndMs: at('2027-01-20T15:00:00Z'),
    firstCharge: true,
    paidAtMs: at('2026-12-20T15:00:00Z'),
    amountBrlCents: 3_000,
    reversal: null,
    ...change,
  };
}

const annual = (change: Partial<StripePayment> = {}) =>
  payment({
    interval: 'year',
    periodStartMs: at('2026-12-31T15:00:00Z'),
    periodEndMs: at('2027-12-31T15:00:00Z'),
    amountBrlCents: 30_005,
    ...change,
  });

const topUp = (change: Partial<StripePayment> = {}) =>
  payment({
    kind: 'top_up',
    subscriptionId: null,
    planId: null,
    interval: null,
    periodStartMs: null,
    periodEndMs: null,
    amountBrlCents: 5_000,
    ...change,
  });

function year(p: StripePayment): number[] {
  return [
    '2026-12',
    ...Array.from({ length: 13 }, (_, k) => `2027-${String(k + 1).padStart(2, '0')}`),
  ]
    .slice(0, 13)
    .map((month) => recognizedInMonth(p, month) ?? NaN);
}

describe('receita reconhecida no mês (#135)', () => {
  it('mensal entra inteiro no mês em que o período começa, mesmo pago depois', () => {
    const p = payment({ paidAtMs: at('2027-01-02T15:00:00Z') });
    expect(recognizedInMonth(p, '2026-12')).toBe(3_000);
    expect(recognizedInMonth(p, '2027-01')).toBe(0);
  });

  it('anual se divide em 12 meses, com a sobra dos centavos nos primeiros', () => {
    const parts = year(annual());
    expect(parts).toEqual([
      2_501, 2_501, 2_501, 2_501, 2_501, 2_500, 2_500, 2_500, 2_500, 2_500, 2_500, 2_500, 0,
    ]);
    expect(parts.reduce((a, b) => a + b)).toBe(30_005);
  });

  it('recarga entra no mês do pagamento', () => {
    expect(recognizedInMonth(topUp(), '2026-12')).toBe(5_000);
    expect(recognizedInMonth(topUp(), '2027-01')).toBe(0);
  });

  it('reembolso no mesmo mês zera; em outro mês entra negativo e não muda o anterior', () => {
    const reversed = (iso: string) =>
      payment({ reversal: { cause: 'refund', eventId: 'e', atMs: at(iso) } });
    expect(recognizedInMonth(reversed('2026-12-22T12:00:00Z'), '2026-12')).toBe(0);
    expect(recognizedInMonth(reversed('2027-01-02T12:00:00Z'), '2026-12')).toBe(3_000);
    expect(recognizedInMonth(reversed('2027-01-02T12:00:00Z'), '2027-01')).toBe(-3_000);
  });

  it('contestação do anual tira o já reconhecido e cancela as parcelas futuras', () => {
    const parts = year(
      annual({ reversal: { cause: 'dispute', eventId: 'e', atMs: at('2027-02-10T12:00:00Z') } }),
    );
    // A parcela de fevereiro (dia 28) começaria depois da contestação: não entra.
    expect(parts.slice(0, 4)).toEqual([2_501, 2_501, -5_002, 0]);
    expect(parts.reduce((a, b) => a + b)).toBe(0);
  });

  it('pagamento sem valor em reais é "sem dado" no mês em que contaria', () => {
    expect(recognizedInMonth(payment({ amountBrlCents: null }), '2026-12')).toBeNull();
    expect(recognizedInMonth(payment({ amountBrlCents: null }), '2027-01')).toBe(0);
  });
});

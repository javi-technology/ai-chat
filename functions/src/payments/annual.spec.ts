import { annualMonthStarts, nextAnnualMonth, type AnnualCycle } from './annual';

/** 2027-01-31T15:00:00Z (12:00 em São Paulo). */
const START = Date.UTC(2027, 0, 31, 15);
const END = Date.UTC(2028, 0, 31, 15);

const cycle: AnnualCycle = {
  subscriptionId: 'sub_1',
  invoiceId: 'in_1',
  eventId: 'evt_1',
  planId: 'plus',
  periodStartMs: START,
  periodEndMs: END,
};

describe('meses do ciclo anual (#10)', () => {
  it('são 12 inícios de mês, no mesmo dia (ou no último dia do mês curto) em São Paulo', () => {
    const starts = annualMonthStarts(cycle);
    expect(starts).toHaveLength(12);
    expect(starts[0]).toBe(START);
    expect(new Date(starts[1] ?? 0).toISOString()).toBe('2027-02-28T15:00:00.000Z');
    expect(new Date(starts[2] ?? 0).toISOString()).toBe('2027-03-31T15:00:00.000Z');
    expect(new Date(starts[11] ?? 0).toISOString()).toBe('2027-12-31T15:00:00.000Z');
  });

  it('o próximo mês é o primeiro início depois de agora; no último mês, não há', () => {
    expect(nextAnnualMonth(cycle, START)).toBe(Date.UTC(2027, 1, 28, 15));
    expect(nextAnnualMonth(cycle, Date.UTC(2027, 11, 31, 15))).toBeNull();
  });
});

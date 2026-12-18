import { saoPauloDate, allowancePeriodId, nextSaoPauloDayStart } from './period';

describe('allowancePeriodId', () => {
  it('Free: dia civil em America/Sao_Paulo (AAAA-MM-DD)', () => {
    // 02:30 UTC de 04/12 ainda é 03/12 em São Paulo (UTC-3).
    expect(allowancePeriodId('free', new Date('2026-12-04T02:30:00Z'))).toBe('2026-12-03');
    expect(allowancePeriodId('free', new Date('2026-12-04T03:00:00Z'))).toBe('2026-12-04');
  });

  it('planos pagos: mês civil em America/Sao_Paulo (AAAA-MM)', () => {
    expect(allowancePeriodId('plus', new Date('2027-01-01T02:00:00Z'))).toBe('2026-12');
    expect(allowancePeriodId('pro', new Date('2027-01-01T03:00:00Z'))).toBe('2027-01');
  });
});

describe('nextSaoPauloDayStart', () => {
  it('meia-noite seguinte em America/Sao_Paulo', () => {
    // 02:30 UTC de 04/12 ainda é 03/12 em São Paulo: o dia acaba às 03:00 UTC.
    expect(new Date(nextSaoPauloDayStart(Date.parse('2026-12-04T02:30:00Z'))).toISOString()).toBe(
      '2026-12-04T03:00:00.000Z',
    );
    expect(new Date(nextSaoPauloDayStart(Date.parse('2026-12-04T03:00:00Z'))).toISOString()).toBe(
      '2026-12-05T03:00:00.000Z',
    );
  });

  it('vira o mês e o ano', () => {
    expect(new Date(nextSaoPauloDayStart(Date.parse('2026-12-31T20:00:00Z'))).toISOString()).toBe(
      '2027-01-01T03:00:00.000Z',
    );
  });
});

describe('saoPauloDate', () => {
  it('dia civil (AAAA-MM-DD) de um instante em America/Sao_Paulo', () => {
    expect(saoPauloDate(Date.parse('2026-12-23T02:59:59Z'))).toBe('2026-12-22');
    expect(saoPauloDate(Date.parse('2026-12-23T03:00:00Z'))).toBe('2026-12-23');
  });
});

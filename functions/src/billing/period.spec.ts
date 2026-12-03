import { allowancePeriodId } from './period';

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

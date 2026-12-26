import { dayStart, monthOf, monthRange } from './month';

describe('mês do relatório em America/Sao_Paulo (#135)', () => {
  it('vai da meia-noite do dia 1 à meia-noite do dia 1 seguinte', () => {
    expect(monthRange('2026-12')).toEqual({
      startMs: Date.parse('2026-12-01T03:00:00Z'),
      endMs: Date.parse('2027-01-01T03:00:00Z'),
    });
  });

  it('dia começa à meia-noite de São Paulo, também no horário de verão antigo', () => {
    expect(dayStart('2026-12-05')).toBe(Date.parse('2026-12-05T03:00:00Z'));
    expect(dayStart('2018-12-05')).toBe(Date.parse('2018-12-05T02:00:00Z'));
  });

  it('o instante antes da meia-noite de São Paulo ainda é do mês anterior', () => {
    expect(monthOf(Date.parse('2027-01-01T02:59:59Z'))).toBe('2026-12');
    expect(monthOf(Date.parse('2027-01-01T03:00:00Z'))).toBe('2027-01');
  });
});

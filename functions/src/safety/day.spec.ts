import { safetyDay } from './day';

describe('safetyDay (dia no fuso de Brasília)', () => {
  it('usa a data de America/Sao_Paulo, não a UTC', () => {
    // 02:00 UTC do dia 11 ainda é 23:00 do dia 10 em Brasília.
    expect(safetyDay(new Date('2026-12-11T02:00:00Z'))).toEqual({
      key: '2026-12-10',
      secondsUntilReset: 3600,
      resetsAt: new Date('2026-12-11T03:00:00Z'),
    });
  });

  it('vira à meia-noite de Brasília (03:00 UTC)', () => {
    expect(safetyDay(new Date('2026-12-11T03:00:00Z')).key).toBe('2026-12-11');
    expect(safetyDay(new Date('2026-12-11T02:59:59Z')).key).toBe('2026-12-10');
  });

  it('o reset nunca é zero', () => {
    expect(safetyDay(new Date('2026-12-11T03:00:00Z')).secondsUntilReset).toBe(86_400);
    expect(safetyDay(new Date('2026-12-11T02:59:59.500Z')).secondsUntilReset).toBe(1);
  });
});

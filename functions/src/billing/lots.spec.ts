import {
  addDeficit,
  addMonths,
  creditLot,
  debitLots,
  expireLots,
  lotsTotal,
  type FranchiseLot,
} from './lots';

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-14T15:00:00Z');

function lot(
  id: string,
  micropoints: number,
  expiresAtMs: number | null,
  kind?: FranchiseLot['kind'],
): FranchiseLot {
  return { id, kind: kind ?? 'monthly', micropoints, expiresAtMs, writeOffs: 0 };
}

describe('addMonths', () => {
  it('soma meses no calendário UTC, mantendo o horário', () => {
    expect(new Date(addMonths(Date.parse('2026-12-14T15:00:00Z'), 3)).toISOString()).toBe(
      '2027-03-14T15:00:00.000Z',
    );
  });

  it('dia que não existe no mês de destino vira o último dia do mês', () => {
    expect(new Date(addMonths(Date.parse('2026-11-30T10:00:00Z'), 3)).toISOString()).toBe(
      '2027-02-28T10:00:00.000Z',
    );
  });
});

describe('addMonths no calendário de America/Sao_Paulo', () => {
  it('concessão às 22:00 BRT de 29/11 vence em 28/02 às 22:00 BRT (29/02 não existe)', () => {
    // 29/11 22:00 BRT = 30/11 01:00 UTC; no calendário UTC daria 27/02 em BRT.
    expect(new Date(addMonths(Date.parse('2026-11-30T01:00:00Z'), 3)).toISOString()).toBe(
      '2027-03-01T01:00:00.000Z',
    );
  });

  it('concessão às 23:30 BRT de 30/01 vence em 30/04 às 23:30 BRT', () => {
    // 30/01 23:30 BRT = 31/01 02:30 UTC; no calendário UTC daria 29/04 em BRT.
    expect(new Date(addMonths(Date.parse('2027-01-31T02:30:00Z'), 3)).toISOString()).toBe(
      '2027-05-01T02:30:00.000Z',
    );
  });

  it('concessão às 21:00 BRT mantém dia e hora de São Paulo', () => {
    expect(new Date(addMonths(Date.parse('2026-12-15T00:00:00Z'), 3)).toISOString()).toBe(
      '2027-03-15T00:00:00.000Z',
    );
  });
});

describe('debitLots (FIFO)', () => {
  it('debita primeiro o pacote que vence antes, depois os seguintes', () => {
    const lots = [lot('2027-01', 5_000, NOW + 60 * DAY), lot('2026-12', 3_000, NOW + 30 * DAY)];

    const { lots: after, debited } = debitLots(lots, 4_000);

    expect(debited).toBe(4_000);
    expect(after).toEqual([
      lot('2027-01', 4_000, NOW + 60 * DAY),
      lot('2026-12', 0, NOW + 30 * DAY),
    ]);
  });

  it('debita no máximo o saldo positivo dos pacotes e devolve o quanto debitou', () => {
    const { lots: after, debited } = debitLots([lot('a', 1_000, NOW + DAY)], 2_500);

    expect(debited).toBe(1_000);
    expect(after).toEqual([lot('a', 0, NOW + DAY)]);
  });

  it('honra a reserva: pacote vencido com saldo retido ainda é debitado primeiro', () => {
    const lots = [lot('novo', 5_000, NOW + 60 * DAY), lot('vencido', 700, NOW - DAY)];

    expect(debitLots(lots, 500).lots).toEqual([
      lot('novo', 5_000, NOW + 60 * DAY),
      lot('vencido', 200, NOW - DAY),
    ]);
  });

  it('saldo sem validade (legado) vem antes dos pacotes datados', () => {
    const lots = [lot('2026-12', 1_000, NOW + DAY), lot('legacy', 300, null, 'legacy')];

    expect(debitLots(lots, 400).lots).toEqual([
      lot('2026-12', 900, NOW + DAY),
      lot('legacy', 0, null, 'legacy'),
    ]);
  });
});

describe('expireLots', () => {
  it('dá baixa no saldo do pacote vencido e o tira da carteira', () => {
    const lots = [lot('2026-09', 1_200, NOW - 1), lot('2026-12', 5_000, NOW + 60 * DAY)];

    const result = expireLots(lots, 0, NOW);

    expect(result.writeOffs).toEqual([{ lotId: '2026-09', seq: 1, micropoints: 1_200 }]);
    expect(result.lots).toEqual([lot('2026-12', 5_000, NOW + 60 * DAY)]);
  });

  it('vence no instante exato da validade', () => {
    expect(expireLots([lot('a', 10, NOW)], 0, NOW).writeOffs).toHaveLength(1);
    expect(expireLots([lot('a', 10, NOW + 1)], 0, NOW).writeOffs).toEqual([]);
  });

  it('pacote vencido e zerado sai sem lançamento', () => {
    const result = expireLots([lot('a', 0, NOW - DAY)], 0, NOW);

    expect(result).toEqual({ lots: [], writeOffs: [] });
  });

  it('desconta o reservado (FIFO): retém no pacote vencido só o que cobre o bloqueio', () => {
    const lots = [lot('vencido', 1_000, NOW - DAY), lot('vigente', 5_000, NOW + 60 * DAY)];

    const result = expireLots(lots, 400, NOW);

    expect(result.writeOffs).toEqual([{ lotId: 'vencido', seq: 1, micropoints: 600 }]);
    expect(result.lots).toEqual([
      { ...lot('vencido', 400, NOW - DAY), writeOffs: 1 },
      lot('vigente', 5_000, NOW + 60 * DAY),
    ]);
  });

  it('com o bloqueio todo sobre o pacote vencido, não dá baixa em nada', () => {
    const result = expireLots([lot('vencido', 1_000, NOW - DAY)], 1_500, NOW);

    expect(result).toEqual({ lots: [lot('vencido', 1_000, NOW - DAY)], writeOffs: [] });
  });

  it('nova baixa do mesmo pacote (sobra depois do acerto) leva o próximo número', () => {
    const retained = { ...lot('vencido', 400, NOW - DAY), writeOffs: 1 };

    expect(expireLots([retained], 0, NOW).writeOffs).toEqual([
      { lotId: 'vencido', seq: 2, micropoints: 400 },
    ]);
  });

  it('não dá baixa em saldo negativo nem em saldo sem validade', () => {
    const lots = [lot('neg', -50, NOW - DAY), lot('legacy', 300, null, 'legacy')];

    expect(expireLots(lots, 0, NOW)).toEqual({ lots, writeOffs: [] });
  });
});

describe('creditLot', () => {
  const MONTHLY = 5_000;
  const ACCUMULATES = { capMultiplier: 2 };

  it('sem saldo anterior, credita a franquia cheia num pacote novo', () => {
    const result = creditLot({
      lots: [],
      allowance: MONTHLY,
      accumulation: ACCUMULATES,
      lot: { id: '2026-12', kind: 'monthly', expiresAtMs: NOW + 90 * DAY },
    });

    expect(result.credit).toBe(MONTHLY);
    expect(result.forgiven).toBe(0);
    expect(result.lots).toEqual([lot('2026-12', MONTHLY, NOW + 90 * DAY)]);
  });

  it('acumula: a sobra do mês anterior continua e o pacote novo entra inteiro', () => {
    const result = creditLot({
      lots: [lot('2026-11', 3_000, NOW + 60 * DAY)],
      allowance: MONTHLY,
      accumulation: ACCUMULATES,
      lot: { id: '2026-12', kind: 'monthly', expiresAtMs: NOW + 90 * DAY },
    });

    expect(result.credit).toBe(MONTHLY);
    expect(lotsTotal(result.lots)).toBe(8_000);
  });

  it('teto 2×: o crédito fica limitado ao espaço até 2× a franquia mensal', () => {
    const result = creditLot({
      lots: [lot('2026-10', 2_000, NOW + 30 * DAY), lot('2026-11', 6_500, NOW + 60 * DAY)],
      allowance: MONTHLY,
      accumulation: ACCUMULATES,
      lot: { id: '2026-12', kind: 'monthly', expiresAtMs: NOW + 90 * DAY },
    });

    expect(result.credit).toBe(1_500);
    expect(lotsTotal(result.lots)).toBe(10_000);
  });

  it('teto 2× já atingido: crédito zero, sem pacote novo e sem cortar o saldo', () => {
    const lots = [lot('2026-11', 12_000, NOW + 60 * DAY)];

    const result = creditLot({
      lots,
      allowance: MONTHLY,
      accumulation: ACCUMULATES,
      lot: { id: '2026-12', kind: 'monthly', expiresAtMs: NOW + 90 * DAY },
    });

    expect(result).toEqual({ lots, credit: 0, forgiven: 0 });
  });

  it('sem acúmulo (Free): credita a franquia do dia mesmo com pacotes mensais remanescentes', () => {
    const result = creditLot({
      lots: [lot('2026-11', 9_000, NOW + 60 * DAY)],
      allowance: 30,
      accumulation: null,
      lot: { id: '2026-12-14', kind: 'daily', expiresAtMs: NOW + DAY },
    });

    expect(result.credit).toBe(30);
    expect(lotsTotal(result.lots)).toBe(9_030);
  });

  it('saldo legacy zerado (ou perdoado) sai do array, sem ficar guardado para sempre', () => {
    const result = creditLot({
      lots: [lot('legacy', -100, null, 'legacy'), lot('2026-11', 200, NOW + 60 * DAY)],
      allowance: MONTHLY,
      accumulation: ACCUMULATES,
      lot: { id: '2026-12', kind: 'monthly', expiresAtMs: NOW + 90 * DAY },
    });

    expect(result.forgiven).toBe(100);
    expect(result.lots.map((l) => l.id)).toEqual(['2026-11', '2026-12']);
    expect(
      creditLot({
        lots: [lot('legacy', 0, null, 'legacy')],
        allowance: 30,
        accumulation: null,
        lot: { id: '2026-12-14', kind: 'daily', expiresAtMs: NOW + DAY },
      }).lots.map((l) => l.id),
    ).toEqual(['2026-12-14']);
  });

  it('perdoa o saldo negativo ao conceder o pacote novo', () => {
    const result = creditLot({
      lots: [lot('2026-11', -100, NOW + 60 * DAY)],
      allowance: MONTHLY,
      accumulation: ACCUMULATES,
      lot: { id: '2026-12', kind: 'monthly', expiresAtMs: NOW + 90 * DAY },
    });

    expect(result.forgiven).toBe(100);
    expect(result.credit).toBe(MONTHLY);
    expect(result.lots).toEqual([
      lot('2026-11', 0, NOW + 60 * DAY),
      lot('2026-12', MONTHLY, NOW + 90 * DAY),
    ]);
  });
});

describe('addDeficit (débito acima da reserva)', () => {
  it('põe o déficit no saldo legacy, sem negativar pacote com validade', () => {
    const lots = [lot('a', 0, NOW + DAY), lot('b', 0, NOW + 30 * DAY)];

    expect(addDeficit(lots, 120)).toEqual([
      lot('a', 0, NOW + DAY),
      lot('b', 0, NOW + 30 * DAY),
      lot('legacy', -120, null, 'legacy'),
    ]);
  });

  it('soma ao saldo legacy que já existe, mantendo a contagem de baixas', () => {
    const datedLegacy = { ...lot('legacy', 0, NOW + DAY), writeOffs: 2 };

    expect(addDeficit([datedLegacy, lot('b', 0, NOW + 30 * DAY)], 120)).toEqual([
      { ...lot('legacy', -120, null, 'legacy'), writeOffs: 2 },
      lot('b', 0, NOW + 30 * DAY),
    ]);
    expect(addDeficit([lot('legacy', -30, null, 'legacy')], 120)).toEqual([
      lot('legacy', -150, null, 'legacy'),
    ]);
  });

  it('sem pacote, cria o saldo legacy negativo (perdoado na próxima concessão)', () => {
    expect(addDeficit([], 120)).toEqual([lot('legacy', -120, null, 'legacy')]);
  });

  it('sem déficit, não muda nada', () => {
    const lots = [lot('a', 0, NOW + DAY)];
    expect(addDeficit(lots, 0)).toBe(lots);
  });
});

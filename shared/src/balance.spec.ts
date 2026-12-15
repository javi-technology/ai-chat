import { balanceSummarySchema, summarizeBalance } from './balance';

const NOW = Date.parse('2026-12-14T15:00:00Z');
const DAY = 86_400_000;

describe('summarizeBalance (#91)', () => {
  it('saldo total disponível: franquia + recarga + cota do Free − reservado', () => {
    expect(
      summarizeBalance(
        {
          franchiseMicropoints: 5_000,
          topupMicropoints: 700,
          heldMicropoints: 200,
          freeQuotaMicropoints: 30,
        },
        NOW,
      ),
    ).toEqual({ availableMicropoints: 5_530, nextExpiration: null });
  });

  it('próxima expiração: o pacote mensal vigente que vence antes, com saldo e data', () => {
    const summary = summarizeBalance(
      {
        franchiseMicropoints: 8_000,
        topupMicropoints: 0,
        heldMicropoints: 0,
        franchiseLots: [
          { kind: 'monthly', micropoints: 5_000, expiresAtMs: NOW + 60 * DAY },
          { kind: 'monthly', micropoints: 3_000, expiresAtMs: Date.parse('2027-01-05T15:00:00Z') },
        ],
      },
      NOW,
    );

    expect(summary.nextExpiration).toEqual({
      micropoints: 3_000,
      expiresAt: '2027-01-05T15:00:00.000Z',
    });
    expect(balanceSummarySchema.parse(summary)).toEqual(summary);
  });

  it('ignora pacote zerado, vencido, a franquia do dia do Free e o saldo sem validade', () => {
    const summary = summarizeBalance(
      {
        franchiseMicropoints: 1_330,
        topupMicropoints: 0,
        heldMicropoints: 0,
        franchiseLots: [
          { kind: 'monthly', micropoints: 0, expiresAtMs: NOW + DAY },
          { kind: 'monthly', micropoints: 400, expiresAtMs: NOW - 1 },
          { kind: 'daily', micropoints: 30, expiresAtMs: NOW + 1_000 },
          { kind: 'legacy', micropoints: 300, expiresAtMs: null },
          { kind: 'monthly', micropoints: 600, expiresAtMs: NOW + 30 * DAY },
        ],
      },
      NOW,
    );

    expect(summary.nextExpiration).toEqual({
      micropoints: 600,
      expiresAt: new Date(NOW + 30 * DAY).toISOString(),
    });
    // Os 400 do pacote vencido (ainda sem baixa) não estão disponíveis.
    expect(summary.availableMicropoints).toBe(930);
  });

  it('pacote vencido sem baixa: só a parte coberta pelo reservado (FIFO) segue no saldo', () => {
    const wallet = {
      franchiseMicropoints: 6_000,
      topupMicropoints: 0,
      franchiseLots: [
        { kind: 'monthly', micropoints: 5_000, expiresAtMs: NOW + 30 * DAY },
        { kind: 'monthly', micropoints: 1_000, expiresAtMs: NOW - DAY },
      ],
    };

    // O bloqueio cai primeiro no pacote vencido (vence antes): fica retido nele.
    expect(summarizeBalance({ ...wallet, heldMicropoints: 400 }, NOW).availableMicropoints).toBe(
      5_000,
    );
    expect(summarizeBalance({ ...wallet, heldMicropoints: 0 }, NOW).availableMicropoints).toBe(
      5_000,
    );
    // Bloqueio maior que o pacote vencido passa para o vigente.
    expect(summarizeBalance({ ...wallet, heldMicropoints: 1_500 }, NOW).availableMicropoints).toBe(
      4_500,
    );
  });

  it('saldo sem validade vem antes no FIFO e absorve o reservado primeiro', () => {
    expect(
      summarizeBalance(
        {
          franchiseMicropoints: 1_300,
          topupMicropoints: 0,
          heldMicropoints: 300,
          franchiseLots: [
            { kind: 'monthly', micropoints: 1_000, expiresAtMs: NOW - DAY },
            { kind: 'legacy', micropoints: 300, expiresAtMs: null },
          ],
        },
        NOW,
      ).availableMicropoints,
    ).toBe(0);
  });

  it('pacotes que vencem no mesmo instante somam', () => {
    const at = NOW + 10 * DAY;
    expect(
      summarizeBalance(
        {
          franchiseMicropoints: 300,
          topupMicropoints: 0,
          heldMicropoints: 0,
          franchiseLots: [
            { kind: 'monthly', micropoints: 100, expiresAtMs: at },
            { kind: 'monthly', micropoints: 200, expiresAtMs: at },
          ],
        },
        NOW,
      ).nextExpiration,
    ).toEqual({ micropoints: 300, expiresAt: new Date(at).toISOString() });
  });
});

describe('summarizeBalance com dado fora do formato (#91, falha fechado)', () => {
  const VALID = { franchiseMicropoints: 1_000, topupMicropoints: 0, heldMicropoints: 0 };
  const LOT = { kind: 'monthly', micropoints: 1_000, expiresAtMs: NOW + DAY };

  it.each<[string, Record<string, unknown>]>([
    ['franquia fracionária', { franchiseMicropoints: 1.5 }],
    ['recarga NaN', { topupMicropoints: Number.NaN }],
    ['reservado infinito', { heldMicropoints: Number.POSITIVE_INFINITY }],
    ['reservado em texto', { heldMicropoints: '0' }],
    ['cota do Free fracionária', { freeQuotaMicropoints: 0.5 }],
    [
      'pacote fracionário (Lupa 2)',
      { franchiseMicropoints: 1.5, franchiseLots: [{ ...LOT, micropoints: 1.5 }] },
    ],
    ['pacote mensal sem validade (Lupa 1)', { franchiseLots: [{ ...LOT, expiresAtMs: null }] }],
    ['validade fracionária', { franchiseLots: [{ ...LOT, expiresAtMs: 0.5 }] }],
  ])('recusa %s em vez de mostrar saldo derivado dele', (_name, patch) => {
    expect(() => summarizeBalance({ ...VALID, ...patch }, NOW)).toThrow(RangeError);
  });
});

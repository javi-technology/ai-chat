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

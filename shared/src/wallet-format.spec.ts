import { parseWallet, WalletFormatError } from './wallet-format';

/** Validade gravada (no Firestore, um `Timestamp`); aqui, um objeto de teste. */
class Stamp {
  constructor(readonly ms: number) {}
}
const toMillis = (value: unknown): number | null | undefined =>
  value instanceof Stamp ? value.ms : value === null ? null : undefined;

const EXPIRES = Date.parse('2027-03-14T15:00:00Z');
const LOT = {
  id: '2026-12',
  kind: 'monthly',
  micropoints: 1_000,
  expiresAt: new Stamp(EXPIRES),
  writeOffs: 0,
};
const WALLET = {
  franchiseMicropoints: 1_000,
  topupMicropoints: 0,
  heldMicropoints: 0,
  franchiseLots: [LOT],
};

function reasonOf(data: unknown): {
  reason: string;
  index: number | undefined;
  field: string | undefined;
} {
  try {
    parseWallet(data, toMillis);
  } catch (error) {
    if (error instanceof WalletFormatError) {
      return { reason: error.reason, index: error.index, field: error.field };
    }
    throw error;
  }
  throw new Error('carteira aceita');
}

describe('parseWallet (#91, falha fechado)', () => {
  it('lê a carteira válida, com a validade em ms', () => {
    expect(
      parseWallet(
        {
          ...WALLET,
          freeQuotaMicropoints: -20,
          freeQuotaPeriodId: '2026-12-14',
          updatedAt: new Stamp(1),
        },
        toMillis,
      ),
    ).toEqual({
      franchiseMicropoints: 1_000,
      topupMicropoints: 0,
      heldMicropoints: 0,
      freeQuotaMicropoints: -20,
      freeQuotaPeriodId: '2026-12-14',
      franchiseLots: [
        { id: '2026-12', kind: 'monthly', micropoints: 1_000, expiresAtMs: EXPIRES, writeOffs: 0 },
      ],
    });
  });

  it('carteira inexistente é saldo zero de verdade', () => {
    expect(parseWallet(undefined, toMillis)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 0,
      heldMicropoints: 0,
    });
  });

  it('carteira anterior à #91 (sem pacotes) e saldo legacy negativo de déficit', () => {
    expect(
      parseWallet({ franchiseMicropoints: 7, topupMicropoints: 3, heldMicropoints: 1 }, toMillis),
    ).toEqual({ franchiseMicropoints: 7, topupMicropoints: 3, heldMicropoints: 1 });
    const legacy = {
      id: 'legacy',
      kind: 'legacy',
      micropoints: -50,
      expiresAt: null,
      writeOffs: 0,
    };
    expect(
      parseWallet({ ...WALLET, franchiseMicropoints: -50, franchiseLots: [legacy] }, toMillis)
        .franchiseLots,
    ).toEqual([
      { id: 'legacy', kind: 'legacy', micropoints: -50, expiresAtMs: null, writeOffs: 0 },
    ]);
  });

  it.each([
    ['monthly com expiresAt null (Lupa 1)', { expiresAt: null }],
    ['daily com expiresAt null', { kind: 'daily', expiresAt: null }],
    ['monthly sem expiresAt', { expiresAt: undefined }],
    ['expiresAt que não é Timestamp', { expiresAt: '2027-03-14' }],
    ['expiresAt em número cru', { expiresAt: EXPIRES }],
    ['legacy com validade', { kind: 'legacy', expiresAt: new Stamp(EXPIRES) }],
    ['expiresAt fracionário', { expiresAt: new Stamp(1.5) }],
    ['micropoints fracionário (Lupa 2)', { micropoints: 1.5 }],
    ['micropoints NaN', { micropoints: Number.NaN }],
    ['micropoints Infinity', { micropoints: Number.POSITIVE_INFINITY }],
    ['micropoints acima do inteiro seguro', { micropoints: 2 ** 53 }],
    ['micropoints em texto', { micropoints: '1000' }],
    ['micropoints negativo em pacote datado', { micropoints: -1 }],
    ['writeOffs em texto (Lupa 3)', { writeOffs: '1' }],
    ['writeOffs null', { writeOffs: null }],
    ['writeOffs ausente', { writeOffs: undefined }],
    ['writeOffs negativo', { writeOffs: -1 }],
    ['writeOffs fracionário', { writeOffs: 0.5 }],
    ['id vazio', { id: '' }],
    ['id que não é texto', { id: 7 }],
    ['kind desconhecido', { kind: 'anual' }],
    ['campo extra', { bonus: 10 }],
  ])('rejeita pacote com %s, apontando o índice', (_name, patch) => {
    const lot = Object.fromEntries(
      Object.entries({ ...LOT, ...patch }).filter(([, value]) => value !== undefined),
    );
    expect(reasonOf({ ...WALLET, franchiseLots: [{ ...LOT, id: 'ok' }, lot] })).toEqual({
      reason: 'invalid_lot',
      index: 1,
      field: undefined,
    });
  });

  it('rejeita pacote que não é objeto e lista que não é array', () => {
    expect(reasonOf({ ...WALLET, franchiseLots: ['lixo'] })).toMatchObject({
      reason: 'invalid_lot',
      index: 0,
    });
    expect(reasonOf({ ...WALLET, franchiseLots: 'quebrado' })).toMatchObject({
      reason: 'not_array',
    });
  });

  it('rejeita id de pacote repetido', () => {
    expect(
      reasonOf({ ...WALLET, franchiseMicropoints: 2_000, franchiseLots: [LOT, LOT] }),
    ).toMatchObject({ reason: 'duplicate_lot', index: 1 });
  });

  it('rejeita franquia diferente da soma dos pacotes', () => {
    expect(reasonOf({ ...WALLET, franchiseMicropoints: 1_001 })).toMatchObject({
      reason: 'franchise_mismatch',
    });
  });

  it.each<[string, unknown]>([
    ['franchiseMicropoints', 1.5],
    ['franchiseMicropoints', '1000'],
    ['franchiseMicropoints', undefined],
    ['topupMicropoints', null],
    ['topupMicropoints', Number.NaN],
    ['topupMicropoints', -1],
    ['heldMicropoints', '0'],
    ['heldMicropoints', Number.POSITIVE_INFINITY],
    ['heldMicropoints', -1],
    ['freeQuotaMicropoints', 0.5],
    ['freeQuotaMicropoints', '30'],
    ['freeQuotaMicropoints', null],
    ['freeQuotaPeriodId', 20261214],
  ])('rejeita %s = %j, sem trocar por zero', (field, value) => {
    const data = Object.fromEntries(
      Object.entries<unknown>({ ...WALLET, [field]: value }).filter(([, v]) => v !== undefined),
    );
    expect(reasonOf(data)).toEqual({ reason: 'invalid_field', field, index: undefined });
  });

  it('rejeita campo desconhecido na carteira e carteira que não é objeto', () => {
    expect(reasonOf({ ...WALLET, bonusMicropoints: 10 })).toEqual({
      reason: 'unexpected_field',
      field: 'bonusMicropoints',
      index: undefined,
    });
    expect(reasonOf('lixo')).toMatchObject({ reason: 'not_object' });
  });

  it('o erro não carrega dado da carteira, só o motivo e o lugar', () => {
    try {
      parseWallet({ ...WALLET, heldMicropoints: 'segredo' }, toMillis);
    } catch (error) {
      expect((error as Error).message).not.toContain('segredo');
      expect((error as WalletFormatError).logFields()).toEqual({
        reason: 'invalid_field',
        field: 'heldMicropoints',
      });
    }
    expect.assertions(2);
  });
});

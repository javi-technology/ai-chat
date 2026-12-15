/**
 * Formato estrito da carteira (`wallets/{uid}`, #91). Toda leitura de saldo,
 * nas Functions e na web, passa por aqui e falha fechado: um valor fora do
 * formato nunca vira zero, nunca é descartado e nunca é arredondado, porque o
 * saldo derivado dele seria gravado de volta pela próxima transação ou
 * mostrado na tela.
 */

export type WalletLotKind = 'daily' | 'monthly' | 'legacy';

/** Pacote de franquia lido, com a validade em ms desde a época. */
export interface WalletLot {
  id: string;
  kind: WalletLotKind;
  /** Inteiro seguro; negativo só no `legacy` (débito acima da reserva). */
  micropoints: number;
  /** Obrigatória em `daily` e `monthly`; `null` só no `legacy`. */
  expiresAtMs: number | null;
  /** Inteiro seguro não negativo: numera a próxima baixa no ledger. */
  writeOffs: number;
}

export interface ParsedWallet {
  franchiseMicropoints: number;
  topupMicropoints: number;
  heldMicropoints: number;
  franchiseLots?: WalletLot[];
  freeQuotaMicropoints?: number;
  freeQuotaPeriodId?: string;
}

export type WalletFormatReason =
  | 'not_object'
  | 'invalid_field'
  | 'unexpected_field'
  | 'not_array'
  | 'invalid_lot'
  | 'duplicate_lot'
  | 'franchise_mismatch';

/**
 * Carteira fora do formato. Carrega só o motivo e o lugar (campo ou índice
 * do pacote), nunca valor da carteira: `logFields()` vai direto para o log.
 */
export class WalletFormatError extends Error {
  readonly index?: number;
  readonly field?: string;

  constructor(
    readonly reason: WalletFormatReason,
    where: { index?: number; field?: string } = {},
  ) {
    super('Carteira fora do formato.');
    this.name = 'WalletFormatError';
    if (where.index !== undefined) this.index = where.index;
    if (where.field !== undefined) this.field = where.field;
  }

  logFields(): { reason: WalletFormatReason; index?: number; field?: string } {
    return {
      reason: this.reason,
      ...(this.index !== undefined ? { index: this.index } : {}),
      ...(this.field !== undefined ? { field: this.field } : {}),
    };
  }
}

/**
 * Converte a validade gravada em ms: `null` para `null` e `undefined` para
 * qualquer valor que não seja uma validade (cada lado passa o seu
 * `Timestamp`).
 */
export type ToMillis = (value: unknown) => number | null | undefined;

const WALLET_KEYS = new Set([
  'franchiseMicropoints',
  'topupMicropoints',
  'heldMicropoints',
  'freeQuotaMicropoints',
  'freeQuotaPeriodId',
  'franchiseLots',
  'updatedAt',
]);
const LOT_KEYS = ['id', 'kind', 'micropoints', 'expiresAt', 'writeOffs'];
const LOT_KINDS: readonly string[] = ['daily', 'monthly', 'legacy'];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSafeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value);
}

function toLot(value: unknown, toMillis: ToMillis): WalletLot | null {
  if (!isRecord(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== LOT_KEYS.length || !LOT_KEYS.every((key) => keys.includes(key))) return null;
  const { id, kind, micropoints, expiresAt, writeOffs } = value;
  if (typeof id !== 'string' || id === '') return null;
  if (typeof kind !== 'string' || !LOT_KINDS.includes(kind)) return null;
  if (!isSafeInteger(micropoints) || (micropoints < 0 && kind !== 'legacy')) return null;
  if (!isSafeInteger(writeOffs) || writeOffs < 0) return null;
  const expiresAtMs = toMillis(expiresAt);
  if (expiresAtMs === undefined) return null;
  if (kind === 'legacy' ? expiresAtMs !== null : !isSafeInteger(expiresAtMs)) return null;
  return { id, kind: kind as WalletLotKind, micropoints, expiresAtMs, writeOffs };
}

function parseLots(stored: unknown, toMillis: ToMillis): WalletLot[] {
  if (!Array.isArray(stored)) throw new WalletFormatError('not_array');
  const ids = new Set<string>();
  return stored.map((value: unknown, index) => {
    const lot = toLot(value, toMillis);
    if (lot === null) throw new WalletFormatError('invalid_lot', { index });
    if (ids.has(lot.id)) throw new WalletFormatError('duplicate_lot', { index });
    ids.add(lot.id);
    return lot;
  });
}

function integerField(doc: Record<string, unknown>, field: string, min?: number): number {
  const value = doc[field];
  if (!isSafeInteger(value) || (min !== undefined && value < min)) {
    throw new WalletFormatError('invalid_field', { field });
  }
  return value;
}

/**
 * Lê a carteira. Documento inexistente (`undefined`) é saldo zero de verdade:
 * o ledger dele está vazio. Documento existente precisa dos três saldos como
 * inteiros seguros (recarga e reservado não negativos); a cota do Free e o
 * dia dela são opcionais, mas no tipo certo quando presentes; os pacotes, se
 * presentes, somam exatamente a franquia.
 */
export function parseWallet(data: unknown, toMillis: ToMillis): ParsedWallet {
  if (data === undefined) {
    return { franchiseMicropoints: 0, topupMicropoints: 0, heldMicropoints: 0 };
  }
  if (!isRecord(data)) throw new WalletFormatError('not_object');
  const unexpected = Object.keys(data).find((key) => !WALLET_KEYS.has(key));
  if (unexpected !== undefined) {
    throw new WalletFormatError('unexpected_field', { field: unexpected });
  }
  const wallet: ParsedWallet = {
    franchiseMicropoints: integerField(data, 'franchiseMicropoints'),
    topupMicropoints: integerField(data, 'topupMicropoints', 0),
    heldMicropoints: integerField(data, 'heldMicropoints', 0),
  };
  if ('freeQuotaMicropoints' in data) {
    wallet.freeQuotaMicropoints = integerField(data, 'freeQuotaMicropoints');
  }
  if ('freeQuotaPeriodId' in data) {
    const periodId = data['freeQuotaPeriodId'];
    if (typeof periodId !== 'string') {
      throw new WalletFormatError('invalid_field', { field: 'freeQuotaPeriodId' });
    }
    wallet.freeQuotaPeriodId = periodId;
  }
  if ('franchiseLots' in data) {
    const lots = parseLots(data['franchiseLots'], toMillis);
    const total = lots.reduce((sum, lot) => sum + lot.micropoints, 0);
    if (!Number.isSafeInteger(total) || total !== wallet.franchiseMicropoints) {
      throw new WalletFormatError('franchise_mismatch');
    }
    wallet.franchiseLots = lots;
  }
  return wallet;
}

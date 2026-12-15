import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { LEGACY_LOT_ID, lotsTotal, type FranchiseLot, type LotKind } from './lots';

/**
 * `wallets/{uid}`: materialização do saldo e documento de serialização do
 * usuário. Toda mutação de dinheiro começa lendo a carteira na transação.
 */
export interface Wallet {
  /** Soma dos pacotes de franquia (`franchiseLots`), quando eles existem. */
  franchiseMicropoints: number;
  /**
   * Pacotes de franquia com validade (#91). Ausente em carteira anterior à
   * #91: o saldo de franquia vira um pacote `legacy` (ver `walletLots`).
   */
  franchiseLots?: FranchiseLot[];
  topupMicropoints: number;
  heldMicropoints: number;
  /**
   * Saldo da cota diária do Free do assinante que zerou (bloco 2), separado
   * do saldo pago: só reserva de modelo do Free pode usá-lo, por construção.
   */
  freeQuotaMicropoints?: number;
  /** Dia (`AAAA-MM-DD`) da última cota concedida; só para o aviso na tela. */
  freeQuotaPeriodId?: string;
}

export function walletRef(db: Firestore, uid: string) {
  return db.doc(`wallets/${uid}`);
}

function numberOrZero(value: unknown): number {
  return typeof value === 'number' ? value : 0;
}

const LOT_KINDS: readonly LotKind[] = ['daily', 'monthly', 'legacy'];

/** Pacote gravado no Firestore (validade como `Timestamp`). */
interface StoredLot {
  id: string;
  kind: LotKind;
  micropoints: number;
  expiresAt: Timestamp | null;
  writeOffs: number;
}

function toLot(value: unknown): FranchiseLot | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, kind, micropoints, expiresAt, writeOffs } = value as Partial<StoredLot>;
  if (typeof id !== 'string' || typeof micropoints !== 'number') return null;
  if (!LOT_KINDS.includes(kind as LotKind)) return null;
  if (expiresAt !== null && !(expiresAt instanceof Timestamp)) return null;
  return {
    id,
    kind: kind as LotKind,
    micropoints,
    expiresAtMs: expiresAt === null ? null : expiresAt.toMillis(),
    writeOffs: typeof writeOffs === 'number' ? writeOffs : 0,
  };
}

function toStoredLot(lot: FranchiseLot): StoredLot {
  return {
    id: lot.id,
    kind: lot.kind,
    micropoints: lot.micropoints,
    expiresAt: lot.expiresAtMs === null ? null : Timestamp.fromMillis(lot.expiresAtMs),
    writeOffs: lot.writeOffs,
  };
}

/**
 * Pacotes gravados na carteira. Ausentes, `undefined` (carteira anterior à
 * #91). Fora do formato, falha fechado com log estruturado: descartar um
 * pacote truncaria o saldo, que a próxima escrita gravaria.
 */
function lotsFromStore(stored: unknown): FranchiseLot[] | undefined {
  if (stored === undefined) return undefined;
  if (!Array.isArray(stored)) {
    logger.error('billing.wallet_invalid_lots', { reason: 'not_array' });
    throw new Error('Carteira com pacotes de franquia fora do formato.');
  }
  return stored.map((value: unknown, index) => {
    const lot = toLot(value);
    if (lot === null) {
      logger.error('billing.wallet_invalid_lots', { reason: 'invalid_lot', index });
      throw new Error('Carteira com pacotes de franquia fora do formato.');
    }
    return lot;
  });
}

/** Carteira inexistente é saldo zero de verdade: o ledger dela está vazio. */
export async function readWalletInTransaction(
  tx: Transaction,
  db: Firestore,
  uid: string,
): Promise<Wallet> {
  const doc = await tx.get(walletRef(db, uid));
  const freeQuotaPeriodId: unknown = doc.get('freeQuotaPeriodId');
  const freeQuotaMicropoints: unknown = doc.get('freeQuotaMicropoints');
  const franchiseLots = lotsFromStore(doc.get('franchiseLots'));
  return {
    franchiseMicropoints: numberOrZero(doc.get('franchiseMicropoints')),
    topupMicropoints: numberOrZero(doc.get('topupMicropoints')),
    heldMicropoints: numberOrZero(doc.get('heldMicropoints')),
    ...(franchiseLots ? { franchiseLots } : {}),
    ...(typeof freeQuotaMicropoints === 'number' ? { freeQuotaMicropoints } : {}),
    ...(typeof freeQuotaPeriodId === 'string' ? { freeQuotaPeriodId } : {}),
  };
}

export function writeWallet(tx: Transaction, db: Firestore, uid: string, wallet: Wallet): void {
  const { franchiseLots, ...rest } = wallet;
  tx.set(walletRef(db, uid), {
    ...rest,
    ...(franchiseLots ? { franchiseLots: franchiseLots.map(toStoredLot) } : {}),
    updatedAt: FieldValue.serverTimestamp(),
  });
}

/**
 * Pacotes da carteira. Carteira anterior à #91 (sem `franchiseLots`) com
 * saldo de franquia vira um pacote `legacy` sem validade, que ganha validade
 * na próxima concessão (`creditAllowance`).
 */
export function walletLots(wallet: Wallet): FranchiseLot[] {
  if (wallet.franchiseLots) return wallet.franchiseLots;
  if (wallet.franchiseMicropoints === 0) return [];
  return [
    {
      id: LEGACY_LOT_ID,
      kind: 'legacy',
      micropoints: wallet.franchiseMicropoints,
      expiresAtMs: null,
      writeOffs: 0,
    },
  ];
}

/** Carteira com os pacotes dados; o saldo de franquia passa a ser a soma deles. */
export function withLots(wallet: Wallet, lots: FranchiseLot[]): Wallet {
  return { ...wallet, franchiseLots: lots, franchiseMicropoints: lotsTotal(lots) };
}

/**
 * Saldo pago livre (franquia do plano + recarga − reservado). Nunca inclui a
 * cota do Free; todo o reservado conta contra ele, o que é conservador.
 */
export function availableBalance(wallet: Wallet): number {
  return wallet.franchiseMicropoints + wallet.topupMicropoints - wallet.heldMicropoints;
}

/** Saldo da cota do Free (só para modelos do Free). */
export function freeQuotaBalance(wallet: Wallet): number {
  return wallet.freeQuotaMicropoints ?? 0;
}

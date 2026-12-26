import { FieldValue, Timestamp, type Firestore, type Transaction } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { parseWallet, WalletFormatError } from '@ai-chat/shared';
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

/** Pacote gravado no Firestore (validade como `Timestamp`). */
interface StoredLot {
  id: string;
  kind: LotKind;
  micropoints: number;
  expiresAt: Timestamp | null;
  writeOffs: number;
}

/** Validade gravada em ms; qualquer coisa que não seja `Timestamp` ou `null` é inválida. */
function timestampMillis(value: unknown): number | null | undefined {
  if (value instanceof Timestamp) return value.toMillis();
  return value === null ? null : undefined;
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
 * Carteira inexistente é saldo zero de verdade: o ledger dela está vazio.
 * Fora do formato estrito (`parseWallet`), falha fechado com log estruturado,
 * sem uid nem valor: trocar um campo por zero, descartar um pacote ou aceitar
 * fração mudaria o saldo, que a próxima escrita gravaria.
 */
export async function readWalletInTransaction(
  tx: Transaction,
  db: Firestore,
  uid: string,
): Promise<Wallet> {
  const doc = await tx.get(walletRef(db, uid));
  try {
    return parseWallet(doc.data(), timestampMillis);
  } catch (error) {
    if (!(error instanceof WalletFormatError)) throw error;
    logger.error('billing.wallet_invalid_lots', error.logFields());
    throw new Error('Carteira fora do formato.', { cause: error });
  }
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

/**
 * Pacote da franquia grátis do Free. O `legacy` entra: em conta Free, o saldo
 * sem validade é franquia de antes da #91 (ver `creditAllowance`).
 */
export function isFreeAllowanceLot({ kind }: Pick<FranchiseLot, 'kind'>): boolean {
  return kind !== 'monthly';
}

/**
 * Saldo pago livre de uma conta Free (#132): recarga e pacotes que sobraram de
 * um plano pago, sem a franquia grátis. Todo o reservado e o déficit contam
 * contra ele, o que é conservador.
 */
export function paidBalance(wallet: Wallet): number {
  const lots = walletLots(wallet).map((lot) =>
    isFreeAllowanceLot(lot) ? { ...lot, micropoints: Math.min(lot.micropoints, 0) } : lot,
  );
  return availableBalance(withLots(wallet, lots));
}

/** Saldo da cota do Free (só para modelos do Free). */
export function freeQuotaBalance(wallet: Wallet): number {
  return wallet.freeQuotaMicropoints ?? 0;
}

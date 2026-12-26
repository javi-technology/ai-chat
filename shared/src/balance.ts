import { z } from 'zod';

/**
 * Resumo do saldo para a tela (#91, regra (c) da Bússola): o saldo total
 * disponível e a próxima expiração de pacote mensal vigente. Mesma regra no
 * `GET /catalog` e na carteira lida em tempo real pela web.
 */
export const balanceSummarySchema = z.object({
  /** Franquia + recarga + cota do Free − reservado, em micropontos. */
  availableMicropoints: z.number().int(),
  /** Pacote mensal vigente que vence antes; `null` sem pacote mensal com saldo. */
  nextExpiration: z
    .object({
      micropoints: z.number().int().positive(),
      /** Fim da validade, em ISO 8601 (UTC). */
      expiresAt: z.iso.datetime(),
    })
    .nullable(),
});

export type BalanceSummary = z.infer<typeof balanceSummarySchema>;

/** O que o resumo lê da carteira (`wallets/{uid}`), com a validade em ms. */
export interface WalletBalance {
  franchiseMicropoints: number;
  topupMicropoints: number;
  heldMicropoints: number;
  freeQuotaMicropoints?: number;
  franchiseLots?: readonly { kind: string; micropoints: number; expiresAtMs: number | null }[];
}

/**
 * Saldo de pacote vencido que ainda não recebeu a baixa e que o reservado não
 * cobre: não está disponível. Mesma atribuição do `expireLots` das Functions:
 * o reservado cai nos pacotes em FIFO (sem validade primeiro, depois quem
 * vence antes), e o pacote vencido só retém a parte coberta.
 */
function expiredUnheld(wallet: WalletBalance, nowMs: number, onlyMonthly: boolean): number {
  const lots = [...(wallet.franchiseLots ?? [])].sort(
    (a, b) => (a.expiresAtMs ?? -Infinity) - (b.expiresAtMs ?? -Infinity),
  );
  let unattributed = Math.max(wallet.heldMicropoints, 0);
  let unavailable = 0;
  for (const lot of lots) {
    const covered = Math.min(unattributed, Math.max(lot.micropoints, 0));
    unattributed -= covered;
    if (
      lot.expiresAtMs !== null &&
      lot.expiresAtMs <= nowMs &&
      lot.micropoints > 0 &&
      (!onlyMonthly || lot.kind === 'monthly')
    ) {
      unavailable += lot.micropoints - covered;
    }
  }
  return unavailable;
}

function assertSafeInteger(value: unknown, name: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${name} precisa ser inteiro seguro.`);
}

/**
 * Falha fechado (#91): saldo derivado de valor fora do formato nunca chega à
 * tela nem ao `GET /catalog`. Quem lê o Firestore valida antes com
 * `parseWallet`; esta checagem é a última barreira.
 */
function assertWalletBalance(wallet: WalletBalance): void {
  assertSafeInteger(wallet.franchiseMicropoints, 'franchiseMicropoints');
  assertSafeInteger(wallet.topupMicropoints, 'topupMicropoints');
  assertSafeInteger(wallet.heldMicropoints, 'heldMicropoints');
  if (wallet.freeQuotaMicropoints !== undefined) {
    assertSafeInteger(wallet.freeQuotaMicropoints, 'freeQuotaMicropoints');
  }
  for (const lot of wallet.franchiseLots ?? []) {
    assertSafeInteger(lot.micropoints, 'micropoints do pacote');
    if (lot.kind === 'legacy' ? lot.expiresAtMs !== null : !Number.isSafeInteger(lot.expiresAtMs)) {
      throw new RangeError('Validade do pacote fora do formato.');
    }
  }
}

/**
 * Saldo de uma conta Free com a franquia grátis parada pelo limite diário
 * (#132): recarga e pacotes que sobraram de um plano pago, menos o reservado e
 * o déficit (como o `paidBalance` das Functions). A reserva feita antes da
 * pausa pode estar coberta pela franquia: ela nunca deixa o saldo negativo.
 */
function paidMicropoints(wallet: WalletBalance, nowMs: number): number {
  const lots = wallet.franchiseLots ?? [
    { kind: 'legacy', micropoints: wallet.franchiseMicropoints },
  ];
  const franchise = lots.reduce(
    (sum, lot) => sum + (lot.kind === 'monthly' ? lot.micropoints : Math.min(lot.micropoints, 0)),
    0,
  );
  const paid = franchise + wallet.topupMicropoints - expiredUnheld(wallet, nowMs, true);
  return Math.max(paid - wallet.heldMicropoints, Math.min(paid, 0));
}

/**
 * Só pacote mensal entra na próxima expiração: a franquia do dia do Free
 * vence todo dia e o saldo sem validade (`legacy`) não tem data. `freePaused`
 * tira a franquia grátis do saldo enquanto ela está parada (#132).
 */
export function summarizeBalance(
  wallet: WalletBalance,
  nowMs: number,
  { freePaused = false }: { freePaused?: boolean } = {},
): BalanceSummary {
  assertWalletBalance(wallet);
  const availableMicropoints = freePaused
    ? paidMicropoints(wallet, nowMs)
    : wallet.franchiseMicropoints +
      wallet.topupMicropoints +
      (wallet.freeQuotaMicropoints ?? 0) -
      wallet.heldMicropoints -
      expiredUnheld(wallet, nowMs, false);
  const live = (wallet.franchiseLots ?? []).filter(
    (lot): lot is { kind: string; micropoints: number; expiresAtMs: number } =>
      lot.kind === 'monthly' &&
      lot.micropoints > 0 &&
      lot.expiresAtMs !== null &&
      lot.expiresAtMs > nowMs,
  );
  if (live.length === 0) return { availableMicropoints, nextExpiration: null };
  const first = Math.min(...live.map((lot) => lot.expiresAtMs));
  const micropoints = live
    .filter((lot) => lot.expiresAtMs === first)
    .reduce((sum, lot) => sum + lot.micropoints, 0);
  return {
    availableMicropoints,
    nextExpiration: { micropoints, expiresAt: new Date(first).toISOString() },
  };
}

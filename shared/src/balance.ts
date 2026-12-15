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
function expiredUnheld(wallet: WalletBalance, nowMs: number): number {
  const lots = [...(wallet.franchiseLots ?? [])].sort(
    (a, b) => (a.expiresAtMs ?? -Infinity) - (b.expiresAtMs ?? -Infinity),
  );
  let unattributed = Math.max(wallet.heldMicropoints, 0);
  let unavailable = 0;
  for (const lot of lots) {
    const covered = Math.min(unattributed, Math.max(lot.micropoints, 0));
    unattributed -= covered;
    if (lot.expiresAtMs !== null && lot.expiresAtMs <= nowMs && lot.micropoints > 0) {
      unavailable += lot.micropoints - covered;
    }
  }
  return unavailable;
}

/**
 * Só pacote mensal entra na próxima expiração: a franquia do dia do Free
 * vence todo dia e o saldo sem validade (`legacy`) não tem data.
 */
export function summarizeBalance(wallet: WalletBalance, nowMs: number): BalanceSummary {
  const availableMicropoints =
    wallet.franchiseMicropoints +
    wallet.topupMicropoints +
    (wallet.freeQuotaMicropoints ?? 0) -
    wallet.heldMicropoints -
    expiredUnheld(wallet, nowMs);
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

import { saoPauloOffsetMinutes } from './period';

/**
 * Pacotes de franquia (#91): cada concessão vira um pacote com validade
 * própria. O saldo de franquia da carteira (`franchiseMicropoints`) é sempre
 * a soma dos pacotes. Funções puras; quem grava é a transação do billing.
 *
 * As três regras decididas pela Bússola na #91 ficam concentradas aqui:
 * - (a) reserva aberta sobre pacote que vence: `debitLots` e `expireLots`;
 * - (b) troca de plano e teto: `creditLot` (e a ordem de consumo do
 *   `settlement.ts`, cota do Free → pacotes → recarga);
 * - (c) exibição: `summarizeBalance` em `@ai-chat/shared`.
 */

/**
 * `daily`: franquia do dia do Free (vence no fim do dia); `monthly`: pacote
 * mensal de plano pago (vence em 3 meses); `legacy`: saldo sem validade
 * conhecida (carteira anterior à #91 ou débito acima da reserva sem pacote),
 * que ganha validade ou é perdoado na próxima concessão.
 */
export type LotKind = 'daily' | 'monthly' | 'legacy';

export interface FranchiseLot {
  /** Período da concessão (`AAAA-MM` ou `AAAA-MM-DD`) ou `legacy`. */
  id: string;
  kind: LotKind;
  /** Saldo restante do pacote, em micropontos (negativo só no `legacy`, por débito acima da reserva). */
  micropoints: number;
  /** Fim da validade em ms desde a época; `null` só no `legacy`. */
  expiresAtMs: number | null;
  /** Baixas por vencimento já lançadas; numera o id da próxima no ledger. */
  writeOffs: number;
}

/** Id do saldo sem validade (ver `LotKind`). */
export const LEGACY_LOT_ID = 'legacy';

/**
 * Soma `months` meses no calendário de America/Sao_Paulo, mantendo a hora
 * local, como o `allowancePeriodId` e o `nextSaoPauloDayStart`; dia
 * inexistente no mês de destino vira o último dia do mês.
 */
export function addMonths(ms: number, months: number): number {
  const local = new Date(ms + saoPauloOffsetMinutes(ms) * 60_000);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const targetLocal = Date.UTC(
    year,
    month,
    Math.min(local.getUTCDate(), lastDay),
    local.getUTCHours(),
    local.getUTCMinutes(),
    local.getUTCSeconds(),
    local.getUTCMilliseconds(),
  );
  return targetLocal - saoPauloOffsetMinutes(targetLocal) * 60_000;
}

export function lotsTotal(lots: readonly FranchiseLot[]): number {
  return lots.reduce((sum, lot) => sum + lot.micropoints, 0);
}

/** Ordem de consumo: sem validade primeiro (é o mais antigo), depois quem vence antes. */
function fifo(lots: readonly FranchiseLot[]): FranchiseLot[] {
  return [...lots].sort((a, b) => (a.expiresAtMs ?? -Infinity) - (b.expiresAtMs ?? -Infinity));
}

function isExpired(lot: FranchiseLot, nowMs: number): boolean {
  return lot.expiresAtMs !== null && lot.expiresAtMs <= nowMs;
}

/**
 * Debita até `amount` dos saldos positivos em FIFO. Regra (a): pacote vencido
 * que ainda tem saldo retido (coberto por reserva aberta) é debitado como os
 * outros, e primeiro, porque venceu antes. Com `usable`, só os pacotes aceitos
 * por ela são debitados.
 */
export function debitLots(
  lots: readonly FranchiseLot[],
  amount: number,
  usable: (lot: FranchiseLot) => boolean = () => true,
): { lots: FranchiseLot[]; debited: number } {
  // Debita em FIFO; o resultado mantém a ordem original.
  let rest = amount;
  const takeById = new Map<string, number>();
  for (const lot of fifo(lots.filter(usable))) {
    const take = Math.min(rest, Math.max(lot.micropoints, 0));
    rest -= take;
    takeById.set(lot.id, take);
  }
  const after = lots.map((lot) => {
    const take = takeById.get(lot.id) ?? 0;
    return take === 0 ? lot : { ...lot, micropoints: lot.micropoints - take };
  });
  return { lots: after, debited: amount - rest };
}

/**
 * Débito acima da reserva (custo real maior que o pior caso, já alertado no
 * acerto) que nem pacotes nem recarga cobrem: vai sempre para o saldo
 * `legacy` (sem validade), o único que pode ficar negativo; pacote com
 * validade nunca fica negativo. Se o `legacy` já existe (inclusive com
 * validade dada pela concessão e já zerado, porque o débito consumiu todos os
 * pacotes antes), o déficit soma a ele e a contagem de baixas continua. A
 * próxima concessão perdoa.
 */
export function addDeficit(lots: FranchiseLot[], deficit: number): FranchiseLot[] {
  if (deficit <= 0) return lots;
  const legacy = lots.find((lot) => lot.id === LEGACY_LOT_ID);
  if (!legacy) {
    return [
      ...lots,
      { id: LEGACY_LOT_ID, kind: 'legacy', micropoints: -deficit, expiresAtMs: null, writeOffs: 0 },
    ];
  }
  return lots.map((lot) =>
    lot === legacy
      ? { ...lot, kind: 'legacy', expiresAtMs: null, micropoints: lot.micropoints - deficit }
      : lot,
  );
}

export interface WriteOff {
  lotId: string;
  /** Número da baixa deste pacote (1, 2, …): id determinístico no ledger. */
  seq: number;
  micropoints: number;
}

/**
 * Regra (a): o pacote vencido dá baixa só no saldo não usado. O bloqueio das
 * reservas abertas (`held`) é atribuído aos pacotes em FIFO; a parte dele que
 * cai num pacote vencido fica retida nele até o acerto ou a liberação, que
 * chamam esta função de novo e dão baixa na sobra. Nunca dá baixa em saldo
 * negativo nem sem validade, então a baixa nunca deixa o usuário negativo.
 */
export function expireLots(
  lots: readonly FranchiseLot[],
  held: number,
  nowMs: number,
): { lots: FranchiseLot[]; writeOffs: WriteOff[] } {
  // Atribui o bloqueio em FIFO; o resultado mantém a ordem original.
  let unattributed = Math.max(held, 0);
  const coveredById = new Map<string, number>();
  for (const lot of fifo(lots)) {
    const covered = Math.min(unattributed, Math.max(lot.micropoints, 0));
    unattributed -= covered;
    coveredById.set(lot.id, covered);
  }
  const writeOffs: WriteOff[] = [];
  const after: FranchiseLot[] = [];
  for (const lot of lots) {
    if (!isExpired(lot, nowMs) || lot.micropoints < 0) {
      after.push(lot);
      continue;
    }
    const covered = coveredById.get(lot.id) ?? 0;
    const writeOff = lot.micropoints - covered;
    if (writeOff > 0) {
      writeOffs.push({ lotId: lot.id, seq: lot.writeOffs + 1, micropoints: writeOff });
    }
    if (covered > 0) {
      after.push({
        ...lot,
        micropoints: covered,
        writeOffs: lot.writeOffs + (writeOff > 0 ? 1 : 0),
      });
    }
  }
  return { lots: after, writeOffs };
}

export interface CreditLotInput {
  lots: readonly FranchiseLot[];
  /** Franquia do período do plano atual, em micropontos. */
  allowance: number;
  /** Plano que acumula (pagos) e seu teto; `null` no Free (sem acúmulo). */
  accumulation: { capMultiplier: number } | null;
  lot: { id: string; kind: LotKind; expiresAtMs: number };
}

/**
 * Concede o pacote do período. Saldo negativo é perdoado (zerado) antes,
 * como antes da #91. Regra (b): o teto usa a franquia do plano atual e só
 * limita este crédito, ao espaço que falta até `capMultiplier ×` a franquia;
 * nunca corta saldo existente. Sem acúmulo (Free), a franquia do dia entra
 * inteira, ao lado de eventuais pacotes mensais de um plano anterior.
 */
export function creditLot({ lots, allowance, accumulation, lot }: CreditLotInput): {
  lots: FranchiseLot[];
  credit: number;
  forgiven: number;
} {
  const forgiven = lots.reduce((sum, l) => sum + Math.max(-l.micropoints, 0), 0);
  // Saldo `legacy` zerado (ou perdoado aqui) não tem mais o que guardar: sai.
  const cleared = lots
    .map((l) => (l.micropoints < 0 ? { ...l, micropoints: 0 } : l))
    .filter((l) => !(l.id === LEGACY_LOT_ID && l.micropoints === 0));
  const credit =
    accumulation === null
      ? allowance
      : Math.min(
          allowance,
          Math.max(0, accumulation.capMultiplier * allowance - lotsTotal(cleared)),
        );
  if (credit === 0 && forgiven === 0) return { lots: [...lots], credit: 0, forgiven: 0 };
  return {
    lots: credit === 0 ? cleared : [...cleared, { ...lot, micropoints: credit, writeOffs: 0 }],
    credit,
    forgiven,
  };
}

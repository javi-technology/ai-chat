import {
  FieldValue,
  type Firestore,
  type QueryDocumentSnapshot,
  type Timestamp,
  type Transaction,
} from 'firebase-admin/firestore';
import { planIdSchema, type PlanId } from '@ai-chat/shared';

export type LedgerEntryType =
  | 'allowance'
  | 'top_up'
  | 'usage'
  | 'refund'
  | 'account_closure'
  /** Baixa do saldo não usado de um pacote de franquia vencido (#91). */
  | 'expiration'
  /** Retirada dos créditos não usados de uma cobrança reembolsada ou contestada (#10). */
  | 'payment_reversal';

/**
 * Lançamento do livro-razão. Só inserção (`create()`): correção é um novo
 * lançamento de `refund`, nunca edição. Este é o único módulo que escreve no
 * ledger.
 */
export interface LedgerEntry {
  uid: string;
  type: LedgerEntryType;
  requestId: string;
  /**
   * Plano do usuário no momento da operação, só em `usage` e `refund` (#130).
   * `null` (reserva anterior ao campo) ou ausente (lançamento anterior) é "sem
   * dado": nunca supor Free.
   */
  planId?: PlanId | null;
  /**
   * Origem do `allowance`: franquia do plano (`plan`) ou cota diária do Free
   * dada ao assinante que zerou (`free_quota`). No `top_up` (#10): pagamento
   * na Stripe (`stripe`) ou concessão manual do suporte (`manual`). No
   * `payment_reversal` (#10): reembolso (`refund`) ou contestação (`dispute`).
   */
  source?: 'plan' | 'free_quota' | 'stripe' | 'manual' | 'refund' | 'dispute';
  /** Evento da Stripe que gerou o lançamento (#10); ausente fora do gateway. */
  gatewayEventId?: string;
  /** Fatura, sessão de checkout ou cobrança da Stripe (ou id da concessão manual). */
  gatewayObjectId?: string;
  /** Pacote de franquia criado (`allowance` do plano) ou baixado (`expiration`) (#91). */
  lotId?: string;
  /** Pacotes da cobrança que o `payment_reversal` retirou (#10). */
  lotIds?: string[];
  /** Validade do pacote criado; só no `allowance` do plano (#91). */
  lotExpiresAt?: Timestamp;
  /** Valor com sinal, em micropontos; soma de `franchise` e `topup`. */
  amountMicropoints: number;
  /** Parte do valor que mexeu no saldo de franquia. */
  franchiseMicropoints: number;
  /** Parte do valor que mexeu no saldo de recarga. */
  topupMicropoints: number;
  /** Parte do valor que mexeu no saldo da cota do Free; ausente quando zero. */
  freeQuotaMicropoints?: number;
  /** Custo real em nano-USD; `null` quando o lançamento não vem de custo. */
  costNanoUsd: number | null;
  /** Parte do custo real absorvida pelo produto (#57); ausente quando zero. */
  absorbedNanoUsd?: number;
  /** `null` quando não há conversão de custo (`account_closure`). */
  conversionRateId: string | null;
  pointsPerUsd: number | null;
  /** Recarga paga (#10): fator pontos/R$ da versão `conversionRateId` e o valor pago. */
  pointsPerBrl?: number;
  amountBrlCents?: number;
  /** Modelo efetivamente servido (campo `model` do stream), não o pedido. */
  model: string | null;
  tokensIn: number | null;
  tokensOut: number | null;
  /** Tokens de raciocínio do consumo; `null` sem dado (nunca zero suposto). */
  reasoningTokens?: number | null;
}

/** Rastro do pagamento que originou o lançamento (#10). */
export interface PaymentReference {
  gatewayEventId: string;
  gatewayObjectId: string;
}

function ledgerEntryPath(uid: string, requestId: string, kind: LedgerEntryType): string {
  return `users/${uid}/ledger/${requestId}_${kind}`;
}

export function ledgerEntryRef(
  db: Firestore,
  uid: string,
  requestId: string,
  kind: LedgerEntryType,
) {
  return db.doc(ledgerEntryPath(uid, requestId, kind));
}

/** Cria o lançamento no id determinístico; falha se ele já existir. */
export function createLedgerEntry(tx: Transaction, db: Firestore, entry: LedgerEntry): void {
  tx.create(ledgerEntryRef(db, entry.uid, entry.requestId, entry.type), {
    ...entry,
    createdAt: FieldValue.serverTimestamp(),
  });
}

/**
 * Teto por registro de custo no relatório mensal (US$ 1.000): acima dele o valor
 * é ilegível, não um gasto real, e poderia estourar a soma do mês.
 */
export const MAX_COST_NANO_USD = 1_000_000_000_000;

function isAmount(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_COST_NANO_USD
  );
}

/** Custo de um lançamento, sem usuário nem pedido, para o relatório mensal (#135). */
export interface UsageCost {
  type: 'usage' | 'refund';
  /** `null`: lançamento anterior à gravação do plano (#130). */
  planId: PlanId | null;
  /** `null`: lançamento sem custo legível; quem soma decide, nunca vira zero. */
  costNanoUsd: number | null;
  absorbedNanoUsd: number;
}

/**
 * Custos lançados no intervalo `[start, end)`, de todos os usuários, pelo
 * `createdAt` (o instante do acerto). Em fluxo, para o mês não caber inteiro na
 * memória. Usa o índice de grupo de coleção do `firestore.indexes.json`.
 */
export async function* usageCostsBetween(
  db: Firestore,
  start: Date,
  end: Date,
): AsyncGenerator<UsageCost> {
  const entries = db
    .collectionGroup('ledger')
    .where('createdAt', '>=', start)
    .where('createdAt', '<', end)
    .select('type', 'planId', 'costNanoUsd', 'absorbedNanoUsd')
    .stream() as AsyncIterable<QueryDocumentSnapshot>;
  for await (const entry of entries) {
    const { type, planId, costNanoUsd, absorbedNanoUsd } = entry.data() as Partial<LedgerEntry>;
    if (type !== 'usage' && type !== 'refund') continue;
    const plan = planIdSchema.safeParse(planId);
    const absorbed: unknown = absorbedNanoUsd ?? 0;
    yield {
      type,
      planId: plan.success ? plan.data : null,
      // Parte absorvida ilegível também deixa o lançamento sem custo confiável.
      costNanoUsd: isAmount(costNanoUsd) && isAmount(absorbed) ? costNanoUsd : null,
      absorbedNanoUsd: isAmount(absorbed) ? absorbed : 0,
    };
  }
}

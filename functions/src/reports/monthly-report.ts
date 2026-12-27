import type { Firestore, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import {
  REPORT_BUCKETS,
  reportMonthSchema,
  type MonthlyReport,
  type ReportBucket,
} from '@ai-chat/shared';
import { MAX_COST_NANO_USD, usageCostsBetween } from '../billing/ledger';
import { unsettledCreationDates } from '../billing/reservation';
import { addTo, bucketOfPlan, totalOf, type BucketTotals } from './bucket-totals';
import { CLASSIFIER_COSTS, IMAGE_COSTS } from './cost-records';
import { amountOrNull, ReportIssues } from './issues';
import { classifierDay, instantOrNull } from './instant';
import { rowAmounts, sumRows, type RowInputs } from './margin';
import { dayStart, monthOf, monthRange } from './month';
import { readMonthlyParameters } from './parameters';
import { readMonthlyRevenue } from './revenue';

/** Consumo lançado no ledger no mês; o que aguarda o acerto fica fora. */
async function readUsage(db: Firestore, start: Date, end: Date, issues: ReportIssues) {
  const usage: BucketTotals = {};
  const absorbed: BucketTotals = {};
  const refunded: BucketTotals = {};
  for await (const cost of usageCostsBetween(db, start, end)) {
    const bucket = bucketOfPlan(cost.planId);
    if (cost.type === 'refund') {
      if (cost.costNanoUsd === null) issues.add('refund_without_cost');
      addTo(refunded, bucket, cost.costNanoUsd);
      continue;
    }
    if (cost.costNanoUsd === null) issues.add('usage_without_cost');
    addTo(usage, bucket, cost.costNanoUsd);
    addTo(absorbed, bucket, cost.absorbedNanoUsd);
  }
  return { usage, absorbed, refunded };
}

/**
 * Totais do classificador. Lê a coleção inteira, que só tem um registro por dia
 * e plano: assim o registro sem dia legível aparece, e o primeiro dia diz quando
 * a gravação começou.
 */
async function readClassifier(db: Firestore, month: string, issues: ReportIssues) {
  const totals = await db.collection(CLASSIFIER_COSTS).get();
  const cost: BucketTotals = {};
  /** Linhas com alguma chamada contada pelo pior caso. */
  const estimated = new Set<ReportBucket>();
  let firstDay: string | null = null;
  for (const total of totals.docs) {
    const day = classifierDay(total.id);
    if (day !== null && (firstDay === null || day < firstDay)) firstDay = day;
    // Sem dia legível, pode ser de qualquer mês.
    if (day !== null && !day.startsWith(month)) continue;
    const bucket = bucketOfPlan(total.get('planId'));
    const costNanoUsd = amountOrNull(total.get('costNanoUsd'), MAX_COST_NANO_USD);
    const callsWithoutCost = amountOrNull(total.get('callsWithoutCost'), Number.MAX_SAFE_INTEGER);
    const recordedDay: unknown = total.get('day') ?? day;
    if (day === null || recordedDay !== day || costNanoUsd === null || callsWithoutCost === null) {
      addTo(cost, bucket, null);
      issues.malformed('invalid_document', CLASSIFIER_COSTS, total.id);
      continue;
    }
    addTo(cost, bucket, costNanoUsd);
    if (callsWithoutCost > 0) estimated.add(bucket);
    issues.add('classifier_cost_estimated', callsWithoutCost);
  }
  return { cost, estimated, startedAtMs: firstDay === null ? null : dayStart(firstDay) };
}

/**
 * Mês da imagem pela data e, sem ela, pelo mês gravado. Data ilegível deixa o
 * registro inválido no mês gravado; sem nenhum dos dois legível, em todo mês.
 */
function imageMonth(record: QueryDocumentSnapshot) {
  const createdAt: unknown = record.get('createdAt') ?? null;
  const createdAtMs = instantOrNull(createdAt, 'timestamp');
  if (createdAtMs !== null) return { createdAtMs, month: monthOf(createdAtMs), valid: true };
  const recorded = reportMonthSchema.safeParse(record.get('month'));
  const month = recorded.success ? recorded.data : null;
  return { createdAtMs, month, valid: month !== null && createdAt === null };
}

/**
 * Lê a coleção inteira uma vez: consulta por data não acha a ilegível. Cada
 * imagem tem um destino só, a contagem do seu mês ou `invalid_document`.
 */
async function readImages(db: Firestore, month: string, issues: ReportIssues) {
  const freeCost: BucketTotals = {};
  /** Linhas com imagem paga cujo custo nunca chegará ao ledger. */
  const lostPaid = new Set<ReportBucket>();
  const empty = () => ({ count: 0, withoutCost: 0, costNanoUsd: 0 });
  const counts = { free: empty(), paid: empty() };
  let startedAtMs: number | null = null;
  const records = db
    .collection(IMAGE_COSTS)
    .select('createdAt', 'month', 'planId', 'paidBy', 'costNanoUsd', 'reconcilable')
    .stream() as AsyncIterable<QueryDocumentSnapshot>;
  for await (const record of records) {
    const image = imageMonth(record);
    if (image.createdAtMs !== null) {
      startedAtMs = Math.min(startedAtMs ?? image.createdAtMs, image.createdAtMs);
    }
    if (image.month !== null && image.month !== month) continue;
    const bucket = bucketOfPlan(record.get('planId'));
    const paidBy: unknown = record.get('paidBy');
    if (!image.valid || (paidBy !== 'product' && paidBy !== 'user')) {
      // Sem saber o mês ou quem paga, não dá para dizer que o custo está completo.
      addTo(freeCost, bucket, null);
      issues.malformed('invalid_document', IMAGE_COSTS, record.id);
      continue;
    }
    const recorded: unknown = record.get('costNanoUsd');
    const cost = amountOrNull(recorded, MAX_COST_NANO_USD);
    const free = paidBy === 'product';
    const count = free ? counts.free : counts.paid;
    count.count += 1;
    if (cost === null) count.withoutCost += 1;
    else count.costNanoUsd += cost;
    if (free) addTo(freeCost, bucket, cost);
    // A paga sem custo, com geração, ainda chega ao ledger pela reconciliação.
    if (cost !== null || (!free && record.get('reconcilable') === true)) continue;
    if (!free) lostPaid.add(bucket);
    const code = free ? 'free_image_without_cost' : 'paid_image_without_cost';
    if (recorded === null) issues.add(code);
    else issues.malformed(code, IMAGE_COSTS, record.id);
  }
  return { freeCost, lostPaid, counts, startedAtMs };
}

/** Reservas sem acerto feitas no mês; a de data ilegível conta em todo mês. */
async function countUnsettled(db: Firestore, startMs: number, endMs: number): Promise<number> {
  return (await unsettledCreationDates(db)).filter((createdAt) => {
    const ms = instantOrNull(createdAt, 'timestamp');
    return ms === null || (ms >= startMs && ms < endMs);
  }).length;
}

/**
 * Relatório mensal de custo, receita e margem por plano (#135). Lê só o que já
 * está no Firestore; não chama a Stripe nem a OpenRouter. Registro malformado
 * vira "sem dado" com aviso, nunca erro.
 */
export async function buildMonthlyReport(
  db: Firestore,
  month: string,
  now: Date,
): Promise<MonthlyReport> {
  const { startMs, endMs } = monthRange(month);
  const [start, end] = [new Date(startMs), new Date(endMs)];
  const issues = new ReportIssues();
  const [parameters, revenue, ledger, classifier, images, unsettled] = await Promise.all([
    readMonthlyParameters(db, month),
    readMonthlyRevenue(db, month, issues),
    readUsage(db, start, end, issues),
    readClassifier(db, month, issues),
    readImages(db, month, issues),
    countUnsettled(db, startMs, endMs),
  ]);
  // Classificador e imagem entraram no mesmo deploy: vale o registro mais antigo.
  const starts = [classifier.startedAtMs, images.startedAtMs].filter((ms) => ms !== null);
  const startedAtMs = starts.length === 0 ? null : Math.min(...starts);
  const recorded = startedAtMs !== null && startedAtMs < endMs;
  // Começou neste mês: o custo anterior ao início falta, então o mês é sem dado.
  const recordedWhole = recorded && startedAtMs < startMs;
  if (now.getTime() < endMs) issues.flag('month_in_progress');
  if (!recorded) issues.flag('cost_not_recorded');
  else if (!recordedWhole) issues.flag('cost_partially_recorded');

  // Só informa: o custo real entra na data do acerto.
  issues.add('usage_cost_pending', unsettled);

  const inputsOf = (bucket: ReportBucket): RowInputs => {
    // A linha das recargas é só de receita: nela o custo é zero de fato.
    const hasRecords = recordedWhole || bucket === 'top_ups';
    return {
      revenueBrlCents: totalOf(revenue, bucket),
      usageNanoUsd: images.lostPaid.has(bucket) ? null : totalOf(ledger.usage, bucket),
      absorbedNanoUsd: totalOf(ledger.absorbed, bucket) ?? 0,
      refundedNanoUsd: totalOf(ledger.refunded, bucket),
      classifierNanoUsd: hasRecords ? totalOf(classifier.cost, bucket) : null,
      freeImageNanoUsd: hasRecords ? totalOf(images.freeCost, bucket) : null,
      estimated: classifier.estimated.has(bucket),
    };
  };
  const rows = REPORT_BUCKETS.map((bucket) => ({
    bucket,
    ...rowAmounts(inputsOf(bucket), parameters),
  }));
  return {
    month,
    parameters,
    recordingStartedAt: startedAtMs === null ? null : new Date(startedAtMs).toISOString(),
    rows,
    total: sumRows(rows),
    images: recorded ? images.counts : null,
    warnings: issues.warnings(),
  };
}

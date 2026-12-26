import type { Firestore, QueryDocumentSnapshot, Timestamp } from 'firebase-admin/firestore';
import {
  planIdSchema,
  REPORT_BUCKETS,
  type MonthlyReport,
  type ReportBucket,
  type ReportWarning,
} from '@ai-chat/shared';
import { usageCostsBetween } from '../billing/ledger';
import { addTo, totalOf, type BucketTotals } from './bucket-totals';
import { CLASSIFIER_COSTS, IMAGE_COSTS } from './cost-records';
import { rowAmounts, sumRows, type RowInputs } from './margin';
import { dayStart, monthRange } from './month';
import { readMonthlyParameters } from './parameters';
import { readMonthlyRevenue } from './revenue';

/** Plano ausente ou ilegível é "sem plano", nunca Free suposto. */
function bucketOf(planId: unknown): ReportBucket {
  const parsed = planIdSchema.safeParse(planId);
  return parsed.success ? parsed.data : 'no_plan';
}

async function readUsage(db: Firestore, startMs: number, endMs: number) {
  const usage: BucketTotals = {};
  const absorbed: BucketTotals = {};
  const refunded: BucketTotals = {};
  const withoutCost = { usage: 0, refund: 0 };
  for await (const cost of usageCostsBetween(db, new Date(startMs), new Date(endMs))) {
    const bucket = bucketOf(cost.planId);
    if (cost.costNanoUsd === null) withoutCost[cost.type] += 1;
    if (cost.type === 'refund') {
      addTo(refunded, bucket, cost.costNanoUsd);
      continue;
    }
    addTo(usage, bucket, cost.costNanoUsd);
    addTo(absorbed, bucket, cost.absorbedNanoUsd);
  }
  return { usage, absorbed, refunded, withoutCost };
}

async function readClassifier(db: Firestore, month: string) {
  const days = await db.collection(CLASSIFIER_COSTS).where('month', '==', month).get();
  const cost: BucketTotals = {};
  /** Linhas com alguma chamada contada pelo pior caso. */
  const estimated = new Set<ReportBucket>();
  for (const day of days.docs) {
    const bucket = bucketOf(day.get('planId'));
    addTo(cost, bucket, day.get('costNanoUsd') as number);
    if ((day.get('callsWithoutCost') as number) > 0) estimated.add(bucket);
  }
  return { cost, estimated };
}

async function readImages(db: Firestore, month: string) {
  const records = db
    .collection(IMAGE_COSTS)
    .where('month', '==', month)
    .select('planId', 'costNanoUsd', 'paidBy', 'reconcilable')
    .stream() as AsyncIterable<QueryDocumentSnapshot>;
  const freeCost: BucketTotals = {};
  /** Linhas com imagem paga cujo custo nunca chegará ao ledger. */
  const lostPaid = new Set<ReportBucket>();
  const empty = () => ({ count: 0, withoutCost: 0, costNanoUsd: 0 });
  const counts = { free: empty(), paid: empty() };
  for await (const record of records) {
    const cost = record.get('costNanoUsd') as number | null;
    const bucket = bucketOf(record.get('planId'));
    const free = record.get('paidBy') === 'product';
    const count = free ? counts.free : counts.paid;
    count.count += 1;
    if (cost === null) count.withoutCost += 1;
    else count.costNanoUsd += cost;
    if (free) addTo(freeCost, bucket, cost);
    else if (cost === null && record.get('reconcilable') !== true) lostPaid.add(bucket);
  }
  return { freeCost, lostPaid, counts };
}

/**
 * Quando os registros da #135 começaram: o mais antigo entre classificador e
 * imagem, que entram no mesmo deploy. `null` sem nenhum.
 */
async function recordingStart(db: Firestore): Promise<number | null> {
  const [classifier, image] = await Promise.all([
    db.collection(CLASSIFIER_COSTS).orderBy('day').limit(1).get(),
    db.collection(IMAGE_COSTS).orderBy('createdAt').limit(1).get(),
  ]);
  const starts: number[] = [];
  const day = classifier.docs[0]?.get('day') as string | undefined;
  if (day !== undefined) starts.push(dayStart(day));
  const createdAt = image.docs[0]?.get('createdAt') as Timestamp | undefined;
  if (createdAt !== undefined) starts.push(createdAt.toMillis());
  return starts.length === 0 ? null : Math.min(...starts);
}

/**
 * Relatório mensal de custo, receita e margem por plano (#135). Lê só o que já
 * está no Firestore; não chama a Stripe nem a OpenRouter.
 */
export async function buildMonthlyReport(
  db: Firestore,
  month: string,
  now: Date,
): Promise<MonthlyReport> {
  const { startMs, endMs } = monthRange(month);
  const [parameters, revenue, ledger, classifier, images, startedAtMs] = await Promise.all([
    readMonthlyParameters(db, month),
    readMonthlyRevenue(db, month),
    readUsage(db, startMs, endMs),
    readClassifier(db, month),
    readImages(db, month),
    recordingStart(db),
  ]);
  const recorded = startedAtMs !== null && startedAtMs < endMs;
  // Começou neste mês: o custo anterior ao início falta, então o mês é sem dado.
  const recordedWhole = recorded && startedAtMs < startMs;
  const inputsOf = (bucket: ReportBucket): RowInputs => {
    // A linha das recargas é só de receita: nela o custo é zero de fato.
    const hasRecords = recordedWhole || bucket === 'top_ups';
    return {
      revenueBrlCents: totalOf(revenue.byBucket, bucket),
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

  const conditions: [ReportWarning, boolean][] = [
    ['month_in_progress', now.getTime() < endMs],
    ['cost_not_recorded', !recorded],
    ['cost_partially_recorded', recorded && !recordedWhole],
    ['classifier_cost_estimated', classifier.estimated.size > 0],
    ['usage_without_cost', ledger.withoutCost.usage > 0],
    ['refund_without_cost', ledger.withoutCost.refund > 0],
    ['free_image_without_cost', images.counts.free.withoutCost > 0],
    ['paid_image_without_cost', images.lostPaid.size > 0],
    ['payment_without_amount', revenue.withoutAmount > 0],
  ];
  return {
    month,
    parameters,
    recordingStartedAt: startedAtMs === null ? null : new Date(startedAtMs).toISOString(),
    rows,
    total: sumRows(rows),
    images: recorded ? images.counts : null,
    warnings: conditions.filter(([, applies]) => applies).map(([warning]) => warning),
  };
}

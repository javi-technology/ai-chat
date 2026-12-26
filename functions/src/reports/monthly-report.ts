import type { Firestore, Timestamp } from 'firebase-admin/firestore';
import {
  planIdSchema,
  REPORT_BUCKETS,
  type MonthlyReport,
  type ReportBucket,
  type ReportWarning,
} from '@ai-chat/shared';
import { usageCostsBetween } from '../billing/ledger';
import { CLASSIFIER_COSTS, IMAGE_COSTS } from './cost-records';
import { rowAmounts, sumRows, type RowInputs } from './margin';
import { monthRange } from './month';
import { readMonthlyParameters } from './parameters';
import { readMonthlyRevenue } from './revenue';

type Totals = Partial<Record<ReportBucket, number>>;

function add(totals: Totals, bucket: ReportBucket, value: number): void {
  totals[bucket] = (totals[bucket] ?? 0) + value;
}

/** Plano ausente ou ilegível é "sem plano", nunca Free suposto. */
function bucketOf(planId: unknown): ReportBucket {
  const parsed = planIdSchema.safeParse(planId);
  return parsed.success ? parsed.data : 'no_plan';
}

async function readUsage(db: Firestore, startMs: number, endMs: number) {
  const [usage, absorbed, refunded]: [Totals, Totals, Totals] = [{}, {}, {}];
  for await (const cost of usageCostsBetween(db, new Date(startMs), new Date(endMs))) {
    const bucket = bucketOf(cost.planId);
    if (cost.type === 'refund') {
      add(refunded, bucket, cost.costNanoUsd);
      continue;
    }
    add(usage, bucket, cost.costNanoUsd);
    add(absorbed, bucket, cost.absorbedNanoUsd);
  }
  return { usage, absorbed, refunded };
}

async function readClassifier(db: Firestore, month: string) {
  const days = await db.collection(CLASSIFIER_COSTS).where('month', '==', month).get();
  const cost: Totals = {};
  let callsWithoutCost = 0;
  for (const day of days.docs) {
    add(cost, bucketOf(day.get('planId')), day.get('costNanoUsd') as number);
    callsWithoutCost += day.get('callsWithoutCost') as number;
  }
  return { cost, callsWithoutCost };
}

async function readImages(db: Firestore, month: string) {
  const records = await db.collection(IMAGE_COSTS).where('month', '==', month).get();
  const freeCost: Totals = {};
  const empty = () => ({ count: 0, withoutCost: 0, costNanoUsd: 0 });
  const counts = { free: empty(), paid: empty() };
  for (const record of records.docs) {
    const cost = record.get('costNanoUsd') as number | null;
    const free = record.get('paidBy') === 'product';
    const count = free ? counts.free : counts.paid;
    count.count += 1;
    if (cost === null) {
      count.withoutCost += 1;
      continue;
    }
    count.costNanoUsd += cost;
    if (free) add(freeCost, bucketOf(record.get('planId')), cost);
  }
  return { freeCost, counts };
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
  if (day !== undefined) {
    const monthStart = monthRange(day.slice(0, 7)).startMs;
    starts.push(monthStart + (Number(day.slice(8)) - 1) * 86_400_000);
  }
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
  const revenueOf: Totals = { plus: revenue.plus, pro: revenue.pro, top_ups: revenue.topUps };
  const inputsOf = (bucket: ReportBucket): RowInputs => {
    // A linha das recargas é só de receita: nela o custo é zero de fato.
    const hasRecords = recorded || bucket === 'top_ups';
    return {
      revenueBrlCents: revenueOf[bucket] ?? 0,
      usageNanoUsd: ledger.usage[bucket] ?? 0,
      absorbedNanoUsd: ledger.absorbed[bucket] ?? 0,
      refundedNanoUsd: ledger.refunded[bucket] ?? 0,
      classifierNanoUsd: hasRecords ? (classifier.cost[bucket] ?? 0) : null,
      freeImageNanoUsd: hasRecords ? (images.freeCost[bucket] ?? 0) : null,
    };
  };
  const rows = REPORT_BUCKETS.map((bucket) => ({
    bucket,
    ...rowAmounts(inputsOf(bucket), parameters),
  }));

  const conditions: [ReportWarning, boolean][] = [
    ['month_in_progress', now.getTime() < endMs],
    ['cost_not_recorded', !recorded],
    ['cost_partially_recorded', recorded && startedAtMs >= startMs],
    ['classifier_cost_estimated', classifier.callsWithoutCost > 0],
    ['free_image_without_cost', images.counts.free.withoutCost > 0],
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

import {
  FieldPath,
  Timestamp,
  type Firestore,
  type QueryDocumentSnapshot,
} from 'firebase-admin/firestore';
import { REPORT_BUCKETS, type MonthlyReport, type ReportBucket } from '@ai-chat/shared';
import { usageCostsBetween } from '../billing/ledger';
import { pendingCostsBetween } from '../billing/reservation';
import { addTo, bucketOfPlan, totalOf, type BucketTotals } from './bucket-totals';
import { CLASSIFIER_COSTS, IMAGE_COSTS } from './cost-records';
import { amountOrNull, MAX_COST_NANO_USD, ReportIssues } from './issues';
import { rowAmounts, sumRows, type RowInputs } from './margin';
import { dayStart, monthRange } from './month';
import { readMonthlyParameters } from './parameters';
import { readMonthlyRevenue } from './revenue';
import { undatedDocs } from './undated';

/** Menor `Timestamp` aceito como data de registro. */
const EPOCH = Timestamp.fromMillis(0);

/** Consumo do mês: o lançado no ledger e, pelo pior caso, o que aguarda o acerto. */
async function readUsage(db: Firestore, start: Date, end: Date, issues: ReportIssues) {
  const usage: BucketTotals = {};
  const absorbed: BucketTotals = {};
  const refunded: BucketTotals = {};
  /** Linhas com consumo contado pelo pior caso. */
  const pending = new Set<ReportBucket>();
  // Antes do ledger: o acerto no meio da leitura repete o custo, em vez de sumir com ele.
  for (const cost of await pendingCostsBetween(db, start, end)) {
    const bucket = bucketOfPlan(cost.planId);
    addTo(usage, bucket, cost.worstCaseNanoUsd);
    pending.add(bucket);
    issues.add('usage_cost_pending');
  }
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
  return { usage, absorbed, refunded, pending };
}

async function readClassifier(db: Firestore, month: string, issues: ReportIssues) {
  // Pelo id (`{dia}_{plano}`), que existe mesmo com campo faltando.
  const days = await db
    .collection(CLASSIFIER_COSTS)
    .where(FieldPath.documentId(), '>=', `${month}-`)
    .where(FieldPath.documentId(), '<', `${month}.`)
    .get();
  const cost: BucketTotals = {};
  /** Linhas com alguma chamada contada pelo pior caso. */
  const estimated = new Set<ReportBucket>();
  for (const day of days.docs) {
    const bucket = bucketOfPlan(day.get('planId'));
    const total = amountOrNull(day.get('costNanoUsd'), MAX_COST_NANO_USD);
    const callsWithoutCost = amountOrNull(day.get('callsWithoutCost'), Number.MAX_SAFE_INTEGER);
    const readable = total !== null && callsWithoutCost !== null;
    addTo(cost, bucket, readable ? total : null);
    if (!readable) {
      issues.malformed('invalid_document', CLASSIFIER_COSTS, day.id);
      continue;
    }
    if (callsWithoutCost > 0) estimated.add(bucket);
    issues.add('classifier_cost_estimated', callsWithoutCost);
  }
  return { cost, estimated };
}

/** Imagens do mês pela data e, sem ela, pelo mês gravado; sem nenhum dos dois, em todo mês. */
async function* imagesOf(db: Firestore, month: string, start: Date, end: Date) {
  const dated = db
    .collection(IMAGE_COSTS)
    .where('createdAt', '>=', start)
    .where('createdAt', '<', end)
    .stream() as AsyncIterable<QueryDocumentSnapshot>;
  for await (const record of dated) yield { record, undated: false };
  for (const record of await undatedDocs(db, IMAGE_COSTS, 'createdAt', EPOCH)) {
    const recordedMonth: unknown = record.get('month');
    const undated = typeof recordedMonth !== 'string';
    if (undated || recordedMonth === month) yield { record, undated };
  }
}

async function readImages(
  db: Firestore,
  month: string,
  start: Date,
  end: Date,
  issues: ReportIssues,
) {
  const freeCost: BucketTotals = {};
  /** Linhas com imagem paga cujo custo nunca chegará ao ledger. */
  const lostPaid = new Set<ReportBucket>();
  const empty = () => ({ count: 0, withoutCost: 0, costNanoUsd: 0 });
  const counts = { free: empty(), paid: empty() };
  for await (const { record, undated } of imagesOf(db, month, start, end)) {
    const bucket = bucketOfPlan(record.get('planId'));
    const paidBy: unknown = record.get('paidBy');
    if (undated || (paidBy !== 'product' && paidBy !== 'user')) {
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
  return { freeCost, lostPaid, counts };
}

/**
 * Quando os registros da #135 começaram: o mais antigo entre classificador e
 * imagem, que entram no mesmo deploy. `null` sem nenhum.
 */
async function recordingStart(db: Firestore): Promise<number | null> {
  const [classifier, image] = await Promise.all([
    db.collection(CLASSIFIER_COSTS).orderBy(FieldPath.documentId()).limit(1).get(),
    db.collection(IMAGE_COSTS).where('createdAt', '>=', EPOCH).orderBy('createdAt').limit(1).get(),
  ]);
  const starts: number[] = [];
  const day = /^\d{4}-\d{2}-\d{2}(?=_)/.exec(classifier.docs[0]?.id ?? '')?.[0];
  if (day !== undefined) starts.push(dayStart(day));
  const createdAt = image.docs[0]?.get('createdAt') as Timestamp | undefined;
  if (createdAt !== undefined) starts.push(createdAt.toMillis());
  return starts.length === 0 ? null : Math.min(...starts);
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
  const [parameters, revenue, ledger, classifier, images, startedAtMs] = await Promise.all([
    readMonthlyParameters(db, month),
    readMonthlyRevenue(db, month, issues),
    readUsage(db, start, end, issues),
    readClassifier(db, month, issues),
    readImages(db, month, start, end, issues),
    recordingStart(db),
  ]);
  const recorded = startedAtMs !== null && startedAtMs < endMs;
  // Começou neste mês: o custo anterior ao início falta, então o mês é sem dado.
  const recordedWhole = recorded && startedAtMs < startMs;
  if (now.getTime() < endMs) issues.flag('month_in_progress');
  if (!recorded) issues.flag('cost_not_recorded');
  else if (!recordedWhole) issues.flag('cost_partially_recorded');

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
      estimated: classifier.estimated.has(bucket) || ledger.pending.has(bucket),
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

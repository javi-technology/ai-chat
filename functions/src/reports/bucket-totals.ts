import { planIdSchema, type ReportBucket } from '@ai-chat/shared';

/** Soma por linha do relatório; `null` é "sem dado". Linha ausente não teve lançamento. */
export type BucketTotals = Partial<Record<ReportBucket, number | null>>;

/** Um valor sem dado deixa a linha inteira sem dado: nunca conta como zero. */
export function addTo(totals: BucketTotals, bucket: ReportBucket, value: number | null): void {
  const current = totals[bucket] === undefined ? 0 : totals[bucket];
  totals[bucket] = current === null || value === null ? null : current + value;
}

/** Zero só quando a linha não teve lançamento. */
export function totalOf(totals: BucketTotals, bucket: ReportBucket): number | null {
  return totals[bucket] === undefined ? 0 : totals[bucket];
}

/** Plano ausente ou ilegível é "sem plano", nunca Free suposto. */
export function bucketOfPlan(planId: unknown): ReportBucket {
  const parsed = planIdSchema.safeParse(planId);
  return parsed.success ? parsed.data : 'no_plan';
}

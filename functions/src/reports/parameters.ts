import { Timestamp, type Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import {
  EMPTY_MONTHLY_PARAMETERS,
  monthlyParametersSchema,
  type MonthlyParameters,
} from '@ai-chat/shared';
import type { AuthenticatedUser } from '../auth/authenticate';

/** `monthlyParameters/{AAAA-MM}`: câmbio e taxas lançados à mão (#135). */
function parametersRef(db: Firestore, month: string) {
  return db.doc(`monthlyParameters/${month}`);
}

/** Mês sem lançamento, ou com documento fora do formato, é "sem dado". */
function parse(month: string, data: Record<string, unknown> | undefined): MonthlyParameters {
  if (data === undefined) return EMPTY_MONTHLY_PARAMETERS;
  const { brlPerUsdE4, openrouterFeeBps, paymentFeeBps, taxBps } = data;
  const values = { brlPerUsdE4, openrouterFeeBps, paymentFeeBps, taxBps };
  const parsed = monthlyParametersSchema.safeParse(values);
  if (parsed.success) return parsed.data;
  logger.error('reports.parameters_invalid', { month });
  return EMPTY_MONTHLY_PARAMETERS;
}

export async function readMonthlyParameters(
  db: Firestore,
  month: string,
): Promise<MonthlyParameters> {
  return parse(month, (await parametersRef(db, month).get()).data());
}

/** Substitui os valores do mês e grava na auditoria o antes e o depois. */
export async function writeMonthlyParameters(
  db: Firestore,
  input: { month: string; parameters: MonthlyParameters; actor: AuthenticatedUser; now: Date },
): Promise<void> {
  const { month, parameters, actor, now } = input;
  const at = Timestamp.fromDate(now);
  const ref = parametersRef(db, month);
  await db.runTransaction(async (tx) => {
    const before = parse(month, (await tx.get(ref)).data());
    tx.set(ref, { ...parameters, updatedAt: at });
    tx.create(db.collection('adminAudit').doc(), {
      action: 'set_monthly_parameters',
      actorUid: actor.uid,
      actorRole: actor.role,
      month,
      before,
      after: parameters,
      createdAt: at,
    });
  });
}

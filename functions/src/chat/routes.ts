import { Router } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { conversationTitleRequestSchema, type PlanId } from '@ai-chat/shared';
import { detectAutomation } from '../abuse/rate-limit';
import { readPlanId } from '../abuse/rate-limit-config';
import { requireAiChatUser } from '../account/require-user';
import { currentUser, type VerifyIdToken } from '../auth/authenticate';
import { readCurrentConversionRate } from '../billing/conversion-rate';
import { creditAllowance } from '../billing/credits';
import { allowancePeriodId } from '../billing/period';
import { listModels, readPlan, type Plan } from '../catalog/catalog';
import { HttpError } from '../errors';
import { buildCatalog } from './catalog-response';
import { createConversation, deleteConversation, renameConversation } from './conversations';

export interface ChatRoutesDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  now: () => Date;
}

export function invalidRequestError(): HttpError {
  return new HttpError(400, 'INVALID_REQUEST', 'Dados inválidos. Confira e tente de novo.');
}

/**
 * Credita a franquia do período (diária no Free, mensal nos pagos), só o que
 * falta para completá-la (bloco 2). Idempotente por período.
 */
export async function ensureAllowance(
  db: Firestore,
  uid: string,
  planId: PlanId,
  plan: Plan,
  now: Date,
): Promise<void> {
  await creditAllowance(db, {
    uid,
    periodId: allowancePeriodId(planId, now),
    allowanceNanoUsd: plan.allowanceNanoUsd,
  });
}

function titleOf(body: unknown): string {
  const parsed = conversationTitleRequestSchema.safeParse(body);
  if (!parsed.success) throw invalidRequestError();
  return parsed.data.title;
}

function idParam(id: string | string[] | undefined): string {
  if (typeof id !== 'string' || id === '') throw invalidRequestError();
  return id;
}

/** Rotas do chat: catálogo, conversas e envio de mensagem. */
export function chatRoutes({ db, verifyIdToken, now }: ChatRoutesDeps): Router {
  const router = Router();
  const chatUser = [...requireAiChatUser({ db, verifyIdToken }), detectAutomation({ db, now })];

  router.get('/catalog', ...chatUser, async (_req, res) => {
    const { uid } = currentUser(res);
    const planId = await readPlanId(db, uid);
    const plan = await readPlan(db, planId);
    // A franquia entra antes de a tela ler o saldo, não só no primeiro envio.
    await ensureAllowance(db, uid, planId, plan, now());
    const [models, rate] = await Promise.all([
      listModels(db),
      db.runTransaction((tx) => readCurrentConversionRate(tx, db), { readOnly: true }),
    ]);
    res.json(buildCatalog(planId, plan, models, rate.pointsPerUsd));
  });

  router.post('/conversations', ...chatUser, async (req, res) => {
    const title = titleOf(req.body);
    const id = await createConversation(db, currentUser(res).uid, title, now());
    res.status(201).json({ id, title });
  });

  router.patch('/conversations/:id', ...chatUser, async (req, res) => {
    const id = idParam(req.params['id']);
    const title = titleOf(req.body);
    await renameConversation(db, currentUser(res).uid, id, title);
    res.json({ id, title });
  });

  router.delete('/conversations/:id', ...chatUser, async (req, res) => {
    await deleteConversation(db, currentUser(res).uid, idParam(req.params['id']));
    res.status(204).end();
  });

  return router;
}

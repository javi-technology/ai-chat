import { Router } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { conversationTitleRequestSchema, summarizeBalance } from '@ai-chat/shared';
import { MemoryRateLimiter } from '../abuse/memory-limiter';
import { detectAutomation, rateLimitMessages } from '../abuse/rate-limit';
import { readPlanAssignment } from '../abuse/rate-limit-config';
import { requireAiChatUser, type ReviewAccount } from '../account/require-user';
import { currentUser, type VerifyIdToken } from '../auth/authenticate';
import { readCurrentConversionRate } from '../billing/conversion-rate';
import { readWallet } from '../billing/credits';
import { listModels, readPlan } from '../catalog/catalog';
import { invalidRequestError } from '../errors';
import { ensureAllowance } from './allowance';
import { resolveActiveModels } from './active-models';
import { buildCatalog } from './catalog-response';
import { sendMessage, type SendMessageDeps } from './send-message';
import { deleteConversation, renameConversation } from './conversations';

export interface ChatRoutesDeps extends Omit<SendMessageDeps, 'db' | 'now'> {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  now: () => Date;
  ipHashSecret: () => string;
  /** Revisão sob demanda da conta (#111) no catálogo e no envio. */
  reviewAccount: ReviewAccount;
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
export function chatRoutes({
  db,
  verifyIdToken,
  now,
  ipHashSecret,
  reviewAccount,
  ...openrouter
}: ChatRoutesDeps): Router {
  const router = Router();
  // Contador por IP em memória, por instância (bloco 6).
  const memory = new MemoryRateLimiter();
  const automation = detectAutomation({ db, now });
  const chatUser = [...requireAiChatUser({ db, verifyIdToken }), automation];
  // Catálogo e envio leem plano e saldo: revisam a conta antes (#111).
  const reviewedUser = [...requireAiChatUser({ db, verifyIdToken, reviewAccount }), automation];

  router.get('/catalog', ...reviewedUser, async (_req, res) => {
    const { uid } = currentUser(res);
    const { planId, source } = await readPlanAssignment(db, uid);
    const plan = await readPlan(db, planId);
    // A franquia entra antes de a tela ler o saldo, não só no primeiro envio.
    await ensureAllowance(db, uid, planId, plan, now(), source);
    const [models, { pointsPerUsd }, wallet] = await Promise.all([
      listModels(db),
      db.runTransaction((tx) => readCurrentConversionRate(tx, db), { readOnly: true }),
      readWallet(db, uid),
    ]);
    const at = now();
    // Mesma carteira e mesmo instante no saldo da tela (#91) e no gatilho (#92).
    const active = await resolveActiveModels(db, {
      uid,
      planId,
      plan,
      now: at,
      catalog: { models, pointsPerUsd, wallet },
    });
    const balance = summarizeBalance(wallet, at.getTime());
    res.json(buildCatalog(planId, plan, models, pointsPerUsd, active, balance));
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

  const send = [
    ...reviewedUser,
    rateLimitMessages({ db, ipHashSecret, now, memory }),
    sendMessage({ db, now, ...openrouter }),
  ];
  // Chat novo: a conversa nasce com a primeira mensagem aceita.
  router.post('/messages', ...send);
  router.post('/conversations/:id/messages', ...send);

  return router;
}

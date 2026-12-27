import { Router, type Request, type Response } from 'express';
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
import { readServicePause } from '../spend/limits';
import { resolveServiceGate } from './service-gate';
import { sendMessage, type SendMessageDeps } from './send-message';
import { deleteConversation, renameConversation } from './conversations';
import { generateImage } from './generate-image';
import { readGeneratedImage } from './image-file';
import { asImageModel, IMAGE_MODEL_ID, imageGenerationCatalog } from './image-model';
import { dailyFreeRemaining } from './image-requests';
import { createImageIntent, parseImageIntent } from './image-intents';
import type { ImageStore } from '../storage/image-store';

export interface ChatRoutesDeps extends Omit<SendMessageDeps, 'db' | 'now'> {
  db: Firestore;
  /** Imagens geradas no Storage (#126). */
  images: ImageStore;
  /** `models/{id}` do modelo de imagem (#126); padrão `IMAGE_MODEL_ID`. */
  imageModelId?: string;
  /** Prazo da geração de imagem na OpenRouter (#126); padrão `IMAGE_TIMEOUT_MS`. */
  imageTimeoutMs?: number;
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
  images,
  imageModelId = IMAGE_MODEL_ID,
  imageTimeoutMs,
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
    const [models, { pointsPerUsd }, wallet, planPause] = await Promise.all([
      listModels(db),
      db.runTransaction((tx) => readCurrentConversionRate(tx, db), { readOnly: true }),
      readWallet(db, uid),
      readServicePause(db, { planId, now: now() }),
    ]);
    const at = now();
    // Mesma carteira e mesmo instante no saldo da tela (#91) e no gatilho (#92).
    const catalog = { models, pointsPerUsd, wallet };
    const active = await resolveActiveModels(db, { uid, planId, plan, now: at, catalog });
    // Limite do dia (#132): no nível 1, o Free com saldo pago só perde a franquia.
    const { pause, paidOnly } = await resolveServiceGate(db, planPause, {
      uid,
      plan,
      now: at,
      catalog,
    });
    const balance = summarizeBalance(wallet, at.getTime(), {
      // A franquia do Free parada não é saldo que ele possa usar.
      freePaused: planId === 'free' && planPause !== null,
    });
    // Geração de imagem (#126): o mesmo catálogo já lido, e a grátis do dia no Free.
    const imageModel = asImageModel(models.find((model) => model.id === imageModelId));
    // Contagem só no Free fora da pausa do nível 1 (#151): na pausa, vale o texto da #142.
    const dailyFree = planId === 'free' && !paidOnly ? await dailyFreeRemaining(db, uid, at) : null;
    res.json({
      ...buildCatalog(planId, plan, models, pointsPerUsd, active, balance),
      imageGeneration: imageGenerationCatalog(imageModel, pointsPerUsd, planId, dailyFree),
      pause,
    });
  });

  router.patch('/conversations/:id', ...chatUser, async (req, res) => {
    const id = idParam(req.params['id']);
    const title = titleOf(req.body);
    await renameConversation(db, currentUser(res).uid, id, title);
    res.json({ id, title });
  });

  router.delete('/conversations/:id', ...chatUser, async (req, res) => {
    await deleteConversation(db, images, currentUser(res).uid, idParam(req.params['id']));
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

  // Geração de imagem (#126): o mesmo limite de envio do chat.
  const generate = [
    ...reviewedUser,
    rateLimitMessages({ db, ipHashSecret, now, memory }),
    generateImage({
      db,
      now,
      images,
      imageModelId,
      ...(imageTimeoutMs === undefined ? {} : { timeoutMs: imageTimeoutMs }),
      ...openrouter,
    }),
  ];
  router.post('/images', ...generate);
  router.post('/conversations/:id/images', ...generate);
  // Cartão de desambiguação (#152): sem custo, mas grava na conversa; o mesmo limite de envio.
  const intent = [
    ...chatUser,
    rateLimitMessages({ db, ipHashSecret, now, memory }),
    async (req: Request, res: Response) => {
      const param: unknown = req.params['id'];
      const body = parseImageIntent(req.body);
      const created = await createImageIntent(db, {
        uid: currentUser(res).uid,
        conversationId: typeof param === 'string' ? param : null,
        ...body,
        now: now(),
      });
      res.status(201).json(created);
    },
  ];
  router.post('/image-intents', ...intent);
  router.post('/conversations/:id/image-intents', ...intent);
  router.get('/conversations/:id/images/:aid', ...chatUser, readGeneratedImage({ db, images }));

  return router;
}

import { Router, type Request, type RequestHandler } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import { monthlyParametersSchema, reportMonthSchema } from '@ai-chat/shared';
import {
  authenticate,
  currentUser,
  requireVerifiedEmail,
  type VerifyIdToken,
} from '../auth/authenticate';
import { adminOnlyError, invalidRequestError } from '../errors';
import { monthRange } from './month';
import { buildMonthlyReport } from './monthly-report';
import { readMonthlyParameters, writeMonthlyParameters } from './parameters';

export interface ReportRoutesDeps {
  db: Firestore;
  verifyIdToken: VerifyIdToken;
  now: () => Date;
}

/** Só `admin`: o suporte, que usa as outras rotas da equipe, não entra. */
const requireAdmin: RequestHandler = (_req, res, next) => {
  next(currentUser(res).role === 'admin' ? undefined : adminOnlyError());
};

function monthParam(req: Request): string {
  const parsed = reportMonthSchema.safeParse(req.params['month']);
  if (!parsed.success) throw invalidRequestError();
  return parsed.data;
}

/** Relatório mensal e os parâmetros de câmbio e taxas dele (#135). */
export function reportRoutes({ db, verifyIdToken, now }: ReportRoutesDeps): Router {
  const router = Router();
  const admin = [authenticate(verifyIdToken), requireVerifiedEmail, requireAdmin];

  router.get('/admin/reports/monthly/:month', ...admin, async (req, res) => {
    const month = monthParam(req);
    const at = now();
    // Mês que não começou só teria zeros enganosos.
    if (monthRange(month).startMs > at.getTime()) throw invalidRequestError();
    res.json(await buildMonthlyReport(db, month, at));
  });

  router.get('/admin/reports/monthly/:month/parameters', ...admin, async (req, res) => {
    const month = monthParam(req);
    res.json({ month, parameters: await readMonthlyParameters(db, month) });
  });

  router.put('/admin/reports/monthly/:month/parameters', ...admin, async (req, res) => {
    const month = monthParam(req);
    const parsed = monthlyParametersSchema.safeParse(req.body);
    if (!parsed.success) throw invalidRequestError();
    const actor = currentUser(res);
    await writeMonthlyParameters(db, { month, parameters: parsed.data, actor, now: now() });
    // Quem lançou fica só no `adminAudit`.
    logger.info('reports.parameters_set', { month });
    res.json({ month, parameters: parsed.data });
  });

  return router;
}

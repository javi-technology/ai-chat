import { Router } from 'express';
import { passwordResetRequestSchema } from '@ai-chat/shared';
import { consumeAuthEmailQuota, type AbuseDeps } from '../abuse/rate-limit';
import { emailMissingError, invalidEmailError } from '../errors';
import { authenticate, bearerToken, currentUser, type VerifyIdToken } from './authenticate';
import type { SendOobEmail } from './oob-email';

export interface AuthEmailRoutesDeps extends AbuseDeps {
  verifyIdToken: VerifyIdToken;
  sendOobEmail: SendOobEmail;
}

/**
 * E-mails do Auth com limite do ai-chat (bloco 6): nova senha e reenvio da
 * verificação. Quem envia é o Firebase; a `chatApi` só limita e pede. O login
 * continua direto no Firebase (desvio registrado no bloco 6 e no ADR).
 */
export function authEmailRoutes(deps: AuthEmailRoutesDeps): Router {
  const { verifyIdToken, sendOobEmail } = deps;
  const router = Router();

  // A resposta é a mesma exista ou não conta com o e-mail.
  router.post('/auth/password-reset', async (req, res) => {
    const body = passwordResetRequestSchema.safeParse(req.body);
    if (!body.success) throw invalidEmailError();
    await consumeAuthEmailQuota(deps, req, res, 'password_reset', body.data.email);
    await sendOobEmail({ requestType: 'PASSWORD_RESET', email: body.data.email });
    res.status(204).end();
  });

  // Só o login do token verificado: nunca um e-mail vindo do corpo.
  router.post('/auth/verification-email', authenticate(verifyIdToken), async (req, res) => {
    const { email, emailVerified } = currentUser(res);
    if (!email) throw emailMissingError();
    if (!emailVerified) {
      await consumeAuthEmailQuota(deps, req, res, 'verification_email', email.toLowerCase());
      const idToken = bearerToken(req);
      if (idToken) await sendOobEmail({ requestType: 'VERIFY_EMAIL', idToken });
    }
    res.status(204).end();
  });

  return router;
}

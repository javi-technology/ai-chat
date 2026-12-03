import { createHmac } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { currentUser } from '../auth/authenticate';
import { rateLimitedError } from '../errors';
import { isBrowserUserAgent, recordAbuseSignal } from './abuse-signals';
import { clientIpKey } from './client-ip';
import type { MemoryRateLimiter, QuotaResult } from './memory-limiter';
import { readPlanId, readRateLimits } from './rate-limit-config';
import { consumeWindows, type RateWindow } from './window-counter';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export interface AbuseDeps {
  db: Firestore;
  /** Segredo do HMAC do IP (`IP_HASH_SECRET` no Secret Manager). */
  ipHashSecret: () => string;
  now: () => Date;
}

export interface MessageRateLimitDeps extends AbuseDeps {
  /** Contador por IP em memória, por instância (aproximado). */
  memory: MemoryRateLimiter;
}

function ipKey(req: Request, secret: string): string {
  return clientIpKey(
    { forwardedFor: req.get('X-Forwarded-For'), remoteAddress: req.socket.remoteAddress },
    secret,
  );
}

/** Recusa com `429 RATE_LIMITED`, `Retry-After` e o sinal `rate_limited`. */
async function refuse(
  db: Firestore,
  res: Response,
  next: NextFunction,
  result: QuotaResult,
  now: Date,
): Promise<void> {
  const retryAfterSeconds = result.retryAfterSeconds ?? 1;
  res.set('Retry-After', String(retryAfterSeconds));
  await recordAbuseSignal(db, currentUser(res).uid, 'rate_limited', now);
  next(rateLimitedError(retryAfterSeconds));
}

/**
 * Limite por IP na criação do perfil do ai-chat (`POST /me`), por hora e por
 * dia. Fica no Firestore, com o IP só como HMAC. Vai depois de `authenticate`.
 */
export function rateLimitProfileCreation({ db, ipHashSecret, now }: AbuseDeps): RequestHandler {
  return async (req, res, next) => {
    const time = now();
    const { profileCreationPerIp } = await readRateLimits(db);
    const windows: RateWindow[] = [
      { name: 'hour', limit: profileCreationPerIp.perHour, windowMs: HOUR },
      { name: 'day', limit: profileCreationPerIp.perDay, windowMs: DAY },
    ];
    const result = await consumeWindows(db, `ip_${ipKey(req, ipHashSecret())}`, windows, time);
    if (result.allowed) next();
    else await refuse(db, res, next, result, time);
  };
}

/**
 * Limite de mensagem para a rota do chat (#9), depois de `requireAiChatUser`:
 * primeiro o IP (rede de segurança, em memória), depois o usuário pelo plano
 * (por minuto e, quando configurado, por hora), no Firestore.
 */
export function rateLimitMessages({
  db,
  ipHashSecret,
  now,
  memory,
}: MessageRateLimitDeps): RequestHandler {
  return async (req, res, next) => {
    const time = now();
    const limits = await readRateLimits(db);
    const byIp = memory.consume(
      ipKey(req, ipHashSecret()),
      limits.messagesPerIpPerMinute,
      MINUTE,
      time,
    );
    if (!byIp.allowed) {
      await refuse(db, res, next, byIp, time);
      return;
    }
    const { uid } = currentUser(res);
    const plan = limits.messages[await readPlanId(db, uid)];
    const windows: RateWindow[] = [{ name: 'minute', limit: plan.perMinute, windowMs: MINUTE }];
    if (plan.perHour !== null) windows.push({ name: 'hour', limit: plan.perHour, windowMs: HOUR });
    const byUser = await consumeWindows(db, `user_${uid}`, windows, time);
    if (byUser.allowed) next();
    else await refuse(db, res, next, byUser, time);
  };
}

export type AuthEmailKind = 'password_reset' | 'verification_email';

/**
 * HMAC do e-mail normalizado para os contadores: o e-mail nunca é gravado nem
 * logado em claro. Usa o segredo do IP com outro prefixo (separação de
 * domínio), sem segredo novo na operação.
 */
function emailKey(email: string, secret: string): string {
  return createHmac('sha256', secret).update(`email:${email}`).digest('base64url').slice(0, 32);
}

/**
 * Limite dos e-mails do Auth pedidos à `chatApi` (nova senha e reenvio da
 * verificação): por IP e por e-mail, por hora, em `config/rateLimits.authEmail`.
 * Recusa com `429 RATE_LIMITED` e `Retry-After`.
 */
export async function consumeAuthEmailQuota(
  { db, ipHashSecret, now }: AbuseDeps,
  req: Request,
  res: Response,
  kind: AuthEmailKind,
  email: string,
): Promise<void> {
  const time = now();
  const secret = ipHashSecret();
  const { authEmail } = await readRateLimits(db);
  const perIp = [{ name: 'hour', limit: authEmail.perIpPerHour, windowMs: HOUR }];
  const perEmail = [{ name: 'hour', limit: authEmail.perEmailPerHour, windowMs: HOUR }];
  for (const [id, windows] of [
    [`${kind}_ip_${ipKey(req, secret)}`, perIp],
    [`${kind}_email_${emailKey(email, secret)}`, perEmail],
  ] as const) {
    const result = await consumeWindows(db, id, windows, time);
    if (!result.allowed) {
      const retryAfterSeconds = result.retryAfterSeconds ?? 1;
      res.set('Retry-After', String(retryAfterSeconds));
      throw rateLimitedError(retryAfterSeconds);
    }
  }
}

/**
 * Detecção passiva de automação (bloco 6): registra User-Agent que não é de
 * navegador e segue. Nunca bloqueia. Vai depois de `authenticate`.
 */
export function detectAutomation({ db, now }: Pick<AbuseDeps, 'db' | 'now'>): RequestHandler {
  return async (req, res, next) => {
    if (!isBrowserUserAgent(req.get('User-Agent'))) {
      await recordAbuseSignal(db, currentUser(res).uid, 'non_browser_user_agent', now());
    }
    next();
  };
}

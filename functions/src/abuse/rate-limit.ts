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

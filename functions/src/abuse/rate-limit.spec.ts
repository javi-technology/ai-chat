import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { rateLimitedErrorSchema } from '@ai-chat/shared';
import { logger } from 'firebase-functions';
import { authenticate } from '../auth/authenticate';
import { errorHandler } from '../errors';
import { fakeIdToken, fakeVerifyIdToken } from '../testing/auth';
import { testDb, testUid } from '../testing/firestore';
import { MemoryRateLimiter } from './memory-limiter';
import { DEFAULT_RATE_LIMITS } from './rate-limit-config';
import { detectAutomation, rateLimitMessages, rateLimitProfileCreation } from './rate-limit';

const db = testDb();
const NOW = new Date('2026-12-03T12:00:30Z');
const BROWSER = 'Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15';

function randomIp(): string {
  const n = () => Math.floor(Math.random() * 250) + 1;
  return `10.${String(n())}.${String(n())}.${String(n())}`;
}

function appWith(handler: express.RequestHandler) {
  const app = express();
  app.post('/probe', authenticate(fakeVerifyIdToken), handler, (_req, res) => {
    res.json({ ok: true });
  });
  app.use(errorHandler);
  return app;
}

function deps() {
  const secret = randomUUID();
  return { db, ipHashSecret: () => secret, now: () => NOW };
}

beforeEach(async () => {
  await db.doc('config/rateLimits').delete();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('rateLimitProfileCreation', () => {
  it('recusa o 6º perfil na hora vindo do mesmo IP com 429 RATE_LIMITED e Retry-After', async () => {
    const app = appWith(rateLimitProfileCreation(deps()));
    const ip = randomIp();
    for (let i = 0; i < 5; i++) {
      const ok = await request(app)
        .post('/probe')
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${fakeIdToken({ uid: testUid() })}`);
      expect(ok.status).toBe(200);
    }

    const uid = testUid();
    const response = await request(app)
      .post('/probe')
      .set('X-Forwarded-For', ip)
      .set('Authorization', `Bearer ${fakeIdToken({ uid })}`);

    expect(response.status).toBe(429);
    expect(response.headers['retry-after']).toBe(String(59 * 60 + 30));
    expect(rateLimitedErrorSchema.parse(response.body)).toEqual({
      code: 'RATE_LIMITED',
      message: 'Muitas tentativas em pouco tempo. Aguarde um pouco e tente de novo.',
      retryAfterSeconds: 59 * 60 + 30,
    });
    expect((await db.doc(`abuseSignals/${uid}_2026-12-03`).get()).get('signals.rate_limited')).toBe(
      1,
    );
  });

  it('não mistura IPs diferentes', async () => {
    const app = appWith(rateLimitProfileCreation(deps()));
    for (let i = 0; i < 5; i++) {
      await request(app)
        .post('/probe')
        .set('X-Forwarded-For', randomIp())
        .set('Authorization', `Bearer ${fakeIdToken({ uid: testUid() })}`);
    }

    const response = await request(app)
      .post('/probe')
      .set('X-Forwarded-For', randomIp())
      .set('Authorization', `Bearer ${fakeIdToken({ uid: testUid() })}`);

    expect(response.status).toBe(200);
  });

  it('usa o limite de config/rateLimits', async () => {
    await db
      .doc('config/rateLimits')
      .set({ ...DEFAULT_RATE_LIMITS, profileCreationPerIp: { perHour: 1, perDay: 1 } });
    const app = appWith(rateLimitProfileCreation(deps()));
    const ip = randomIp();
    const bearer = () => `Bearer ${fakeIdToken({ uid: testUid() })}`;

    await request(app).post('/probe').set('X-Forwarded-For', ip).set('Authorization', bearer());
    const response = await request(app)
      .post('/probe')
      .set('X-Forwarded-For', ip)
      .set('Authorization', bearer());

    expect(response.status).toBe(429);
  });
});

describe('rateLimitMessages', () => {
  async function send(app: express.Express, uid: string, ip = randomIp()) {
    return request(app)
      .post('/probe')
      .set('X-Forwarded-For', ip)
      .set('Authorization', `Bearer ${fakeIdToken({ uid })}`);
  }

  it('aplica o limite por minuto do plano Free (10)', async () => {
    const app = appWith(rateLimitMessages({ ...deps(), memory: new MemoryRateLimiter() }));
    const uid = testUid();
    for (let i = 0; i < 10; i++) expect((await send(app, uid)).status).toBe(200);

    const response = await send(app, uid);

    expect(response.status).toBe(429);
    expect(response.headers['retry-after']).toBe('30');
  });

  it('dá mais folga ao plano Pro (30 por minuto)', async () => {
    const app = appWith(rateLimitMessages({ ...deps(), memory: new MemoryRateLimiter() }));
    const uid = testUid();
    await db.doc(`users/${uid}`).set({ planId: 'pro' });
    for (let i = 0; i < 30; i++) expect((await send(app, uid)).status).toBe(200);

    expect((await send(app, uid)).status).toBe(429);
  });

  it('aplica o limite por hora do Free', async () => {
    await db.doc('config/rateLimits').set({
      ...DEFAULT_RATE_LIMITS,
      messages: { ...DEFAULT_RATE_LIMITS.messages, free: { perMinute: 50, perHour: 2 } },
    });
    const app = appWith(rateLimitMessages({ ...deps(), memory: new MemoryRateLimiter() }));
    const uid = testUid();
    await send(app, uid);
    await send(app, uid);

    const response = await send(app, uid);

    expect(response.status).toBe(429);
    expect(response.headers['retry-after']).toBe(String(59 * 60 + 30));
  });

  it('usa o limite por IP como rede de segurança, entre usuários diferentes', async () => {
    await db.doc('config/rateLimits').set({ ...DEFAULT_RATE_LIMITS, messagesPerIpPerMinute: 3 });
    const app = appWith(rateLimitMessages({ ...deps(), memory: new MemoryRateLimiter() }));
    const ip = randomIp();
    for (let i = 0; i < 3; i++) expect((await send(app, testUid(), ip)).status).toBe(200);

    expect((await send(app, testUid(), ip)).status).toBe(429);
  });
});

describe('detectAutomation', () => {
  it('registra User-Agent que não é de navegador, sem bloquear', async () => {
    const app = appWith(detectAutomation(deps()));
    const uid = testUid();
    const info = vi.spyOn(logger, 'info');

    const response = await request(app)
      .post('/probe')
      .set('User-Agent', 'python-requests/2.32')
      .set('Authorization', `Bearer ${fakeIdToken({ uid })}`);

    expect(response.status).toBe(200);
    expect(info).toHaveBeenCalledWith('abuse_signal', {
      uid,
      signal: 'non_browser_user_agent',
      count: 1,
    });
  });

  it('não registra nada para navegador', async () => {
    const app = appWith(detectAutomation(deps()));
    const uid = testUid();

    await request(app)
      .post('/probe')
      .set('User-Agent', BROWSER)
      .set('Authorization', `Bearer ${fakeIdToken({ uid })}`);

    expect((await db.doc(`abuseSignals/${uid}_2026-12-03`).get()).exists).toBe(false);
  });
});

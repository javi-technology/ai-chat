import { Timestamp } from 'firebase-admin/firestore';
import { testDb, testUid } from '../testing/firestore';
import { consumeWindows } from './window-counter';

const db = testDb();
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

function at(iso: string): Date {
  return new Date(iso);
}

describe('consumeWindows', () => {
  it('conta na janela e recusa ao passar do limite, com o tempo de espera', async () => {
    const id = testUid();
    const windows = [{ name: 'minute', limit: 2, windowMs: MINUTE }];
    const now = at('2026-12-03T12:00:15Z');

    expect((await consumeWindows(db, id, windows, now)).allowed).toBe(true);
    expect((await consumeWindows(db, id, windows, now)).allowed).toBe(true);
    expect(await consumeWindows(db, id, windows, now)).toEqual({
      allowed: false,
      retryAfterSeconds: 45,
    });
  });

  it('recomeça a contagem na janela seguinte', async () => {
    const id = testUid();
    const windows = [{ name: 'minute', limit: 1, windowMs: MINUTE }];
    await consumeWindows(db, id, windows, at('2026-12-03T12:00:15Z'));

    expect((await consumeWindows(db, id, windows, at('2026-12-03T12:01:00Z'))).allowed).toBe(true);
  });

  it('recusa pela janela mais apertada e não conta a tentativa recusada', async () => {
    const id = testUid();
    const windows = [
      { name: 'minute', limit: 10, windowMs: MINUTE },
      { name: 'hour', limit: 2, windowMs: HOUR },
    ];
    await consumeWindows(db, id, windows, at('2026-12-03T12:00:00Z'));
    await consumeWindows(db, id, windows, at('2026-12-03T12:10:00Z'));

    const refused = await consumeWindows(db, id, windows, at('2026-12-03T12:20:00Z'));

    expect(refused).toEqual({ allowed: false, retryAfterSeconds: 40 * 60 });
    const stored = await db.doc(`rateLimits/${id}`).get();
    expect(stored.get('minuteCount')).toBe(1);
    expect(stored.get('hourCount')).toBe(2);
  });

  it('marca expiresAt para a política de TTL apagar o contador', async () => {
    const id = testUid();
    await consumeWindows(
      db,
      id,
      [{ name: 'hour', limit: 5, windowMs: HOUR }],
      at('2026-12-03T12:20:00Z'),
    );

    const expiresAt = (await db.doc(`rateLimits/${id}`).get()).get('expiresAt') as Timestamp;
    expect(expiresAt.toDate()).toEqual(at('2026-12-03T13:00:00Z'));
  });

  it('serializa requisições simultâneas sem passar do limite', async () => {
    const id = testUid();
    const windows = [{ name: 'minute', limit: 2, windowMs: MINUTE }];
    const now = at('2026-12-03T12:00:15Z');

    const results = await Promise.all(
      Array.from({ length: 3 }, () => consumeWindows(db, id, windows, now)),
    );

    expect(results.filter((r) => r.allowed)).toHaveLength(2);
  }, 60_000);
});

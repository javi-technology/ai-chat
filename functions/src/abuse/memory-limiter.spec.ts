import { MemoryRateLimiter } from './memory-limiter';

describe('MemoryRateLimiter', () => {
  it('permite até o limite na janela e devolve quanto esperar depois', () => {
    const limiter = new MemoryRateLimiter();
    const now = new Date('2026-12-03T12:00:10Z');

    expect(limiter.consume('ip', 2, 60_000, now).allowed).toBe(true);
    expect(limiter.consume('ip', 2, 60_000, now).allowed).toBe(true);
    expect(limiter.consume('ip', 2, 60_000, now)).toEqual({
      allowed: false,
      retryAfterSeconds: 50,
    });
  });

  it('zera na janela seguinte', () => {
    const limiter = new MemoryRateLimiter();
    limiter.consume('ip', 1, 60_000, new Date('2026-12-03T12:00:10Z'));

    expect(limiter.consume('ip', 1, 60_000, new Date('2026-12-03T12:01:00Z')).allowed).toBe(true);
  });

  it('separa as chaves', () => {
    const limiter = new MemoryRateLimiter();
    const now = new Date('2026-12-03T12:00:10Z');
    limiter.consume('a', 1, 60_000, now);

    expect(limiter.consume('b', 1, 60_000, now).allowed).toBe(true);
  });

  it('descarta janelas vencidas para não crescer sem limite', () => {
    const limiter = new MemoryRateLimiter();
    limiter.consume('a', 1, 60_000, new Date('2026-12-03T12:00:10Z'));
    limiter.consume('b', 1, 60_000, new Date('2026-12-03T12:05:00Z'));

    expect(limiter.size()).toBe(1);
  });
});

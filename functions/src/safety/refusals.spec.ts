import { HttpError } from '../errors';
import { testDb, testUid } from '../testing/firestore';
import { beginPaidClassification, finishPaidClassification } from './refusals';

const db = testDb();
// 12:01 em Brasília; a janela de 10 min começa às 15:00 UTC.
const NOW = new Date('2026-12-10T15:01:00Z');

function at(minutes: number): Date {
  return new Date(NOW.getTime() + minutes * 60_000);
}

async function refuse(uid: string, now: Date) {
  const slot = await beginPaidClassification(db, uid, now);
  await finishPaidClassification(db, uid, slot, 'refused');
}

async function errorOf(promise: Promise<unknown>): Promise<HttpError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HttpError) return error;
    throw error;
  }
  throw new Error('Esperava um HttpError.');
}

describe('contador de recusas e falhas antes da classificação paga', () => {
  it('5 recusas em 10 minutos: 429 TOO_MANY_REFUSALS até o fim da janela', async () => {
    const uid = testUid();
    for (let i = 0; i < 5; i += 1) await refuse(uid, NOW);

    const error = await errorOf(beginPaidClassification(db, uid, NOW));

    expect(error.status).toBe(429);
    expect(error.code).toBe('TOO_MANY_REFUSALS');
    expect(error.details).toEqual({ retryAfterSeconds: 9 * 60 });
  });

  it('falha técnica conta como recusa', async () => {
    const uid = testUid();
    for (let i = 0; i < 5; i += 1) {
      const slot = await beginPaidClassification(db, uid, NOW);
      await finishPaidClassification(db, uid, slot, 'failed');
    }
    await expect(beginPaidClassification(db, uid, NOW)).rejects.toThrow(HttpError);
  });

  it('classificação aprovada não conta', async () => {
    const uid = testUid();
    for (let i = 0; i < 8; i += 1) {
      const slot = await beginPaidClassification(db, uid, NOW);
      await finishPaidClassification(db, uid, slot, 'allowed');
    }
    await expect(beginPaidClassification(db, uid, NOW)).resolves.toBeDefined();
  });

  it('libera quando a janela de 10 minutos expira', async () => {
    const uid = testUid();
    for (let i = 0; i < 5; i += 1) await refuse(uid, NOW);
    await expect(beginPaidClassification(db, uid, at(8))).rejects.toThrow(HttpError);
    await expect(beginPaidClassification(db, uid, at(9))).resolves.toBeDefined();
  });

  it('20 no dia de Brasília: 429 até a meia-noite, mesmo com a janela curta livre', async () => {
    const uid = testUid();
    for (let window = 0; window < 4; window += 1) {
      for (let i = 0; i < 5; i += 1) await refuse(uid, at(window * 10));
    }

    const error = await errorOf(beginPaidClassification(db, uid, at(40)));

    expect(error.code).toBe('TOO_MANY_REFUSALS');
    // 12:41 em Brasília: faltam 11 h 19 min para a meia-noite.
    expect(error.details).toEqual({ retryAfterSeconds: 11 * 3600 + 19 * 60 });
    // Meia-noite de Brasília = 03:00 UTC do dia seguinte.
    await expect(
      beginPaidClassification(db, uid, new Date('2026-12-11T03:00:00Z')),
    ).resolves.toBeDefined();
  });

  it('classificações simultâneas não passam do limite: contam como recusa até o resultado', async () => {
    const uid = testUid();

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => beginPaidClassification(db, uid, NOW)),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(5);
  }, 30_000);

  it('aprovação depois da virada da janela não desconta da janela nova', async () => {
    const uid = testUid();
    const slot = await beginPaidClassification(db, uid, at(8));
    for (let i = 0; i < 5; i += 1) await refuse(uid, at(9));

    await finishPaidClassification(db, uid, slot, 'allowed');

    await expect(beginPaidClassification(db, uid, at(9))).rejects.toThrow(HttpError);
  });
});

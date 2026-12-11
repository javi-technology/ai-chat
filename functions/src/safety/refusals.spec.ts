import type { Timestamp } from 'firebase-admin/firestore';
import { HttpError } from '../errors';
import { testDb, testUid } from '../testing/firestore';
import { beginPaidClassification, finishPaidClassification } from './refusals';

const db = testDb();
// 12:01 em Brasília. A janela de 10 minutos é móvel: conta as vagas dos
// últimos 10 minutos a partir de cada tentativa.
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
  it('5 recusas em 10 minutos: 429 TOO_MANY_REFUSALS até a mais antiga sair da janela', async () => {
    const uid = testUid();
    await refuse(uid, NOW);
    for (let i = 0; i < 4; i += 1) await refuse(uid, at(3));

    const error = await errorOf(beginPaidClassification(db, uid, at(4)));

    expect(error.status).toBe(429);
    expect(error.code).toBe('TOO_MANY_REFUSALS');
    // A mais antiga (NOW) sai da janela em NOW + 10 min: faltam 6 minutos.
    expect(error.details).toEqual({ retryAfterSeconds: 6 * 60 });
  });

  it('janela móvel: 5 recusas às 15:09:59 e mais 5 às 15:10:00 não passam (QA-02)', async () => {
    const uid = testUid();
    const before = new Date('2026-12-10T15:09:59Z');
    const after = new Date('2026-12-10T15:10:00Z');
    for (let i = 0; i < 5; i += 1) await refuse(uid, before);

    const error = await errorOf(beginPaidClassification(db, uid, after));

    expect(error.code).toBe('TOO_MANY_REFUSALS');
    expect(error.details).toEqual({ retryAfterSeconds: 599 });
  });

  it('virada exata: a vaga sai da janela 10 minutos depois, nem 1 ms antes', async () => {
    const uid = testUid();
    for (let i = 0; i < 5; i += 1) await refuse(uid, NOW);
    const exit = NOW.getTime() + 10 * 60_000;

    const error = await errorOf(beginPaidClassification(db, uid, new Date(exit - 1)));
    expect(error.details).toEqual({ retryAfterSeconds: 1 });
    await expect(beginPaidClassification(db, uid, new Date(exit))).resolves.toBeDefined();
  });

  it('expiresAt cobre a janela móvel da vaga mais recente e a meia-noite de Brasília (QA-03)', async () => {
    const uid = testUid();
    // 23:59:59 em Brasília: o dia vira às 03:00:00Z, a janela vai até 03:09:59Z.
    const late = new Date('2026-12-12T02:59:59Z');
    for (let i = 0; i < 5; i += 1) await refuse(uid, late);

    const expiresAt = (await db.doc(`safetyRefusals/${uid}`).get()).get('expiresAt') as Timestamp;

    expect(expiresAt.toMillis()).toBeGreaterThanOrEqual(late.getTime() + 10 * 60_000);
    expect(expiresAt.toMillis()).toBeGreaterThanOrEqual(Date.parse('2026-12-12T03:00:00Z'));
  });

  it('transação atrasada com horário mais antigo não recua o expiresAt (QA-03)', async () => {
    const uid = testUid();
    const older = new Date('2026-12-12T02:59:58Z');
    const newer = new Date('2026-12-12T02:59:59Z');
    // As quatro admissões de 02:59:59Z concluem antes da que começou às 02:59:58Z.
    for (let i = 0; i < 4; i += 1) await refuse(uid, newer);
    await refuse(uid, older);

    const doc = await db.doc(`safetyRefusals/${uid}`).get();
    const expiresAt = doc.get('expiresAt') as Timestamp;

    expect(doc.get('recent')).toHaveLength(5);
    expect(expiresAt.toMillis()).toBeGreaterThanOrEqual(newer.getTime() + 10 * 60_000);
  });

  describe('admissão atrasada do dia anterior (QA-04)', () => {
    // 02:59:59Z é 23:59:59 do dia 11 em Brasília; 03:00:00Z já é o dia 12.
    const lateDay11 = new Date('2026-12-12T02:59:59Z');
    const day12 = (minutes: number) =>
      new Date(Date.parse('2026-12-12T03:00:00Z') + minutes * 60_000);

    it('não recua o dia: a atrasada conta no dia 12 e a 21ª do dia 12 dá 429', async () => {
      const uid = testUid();
      for (let i = 0; i < 4; i += 1) await refuse(uid, day12(0));
      // A admissão de 02:59:59Z só conclui depois das quatro.
      const late = await beginPaidClassification(db, uid, lateDay11);
      await finishPaidClassification(db, uid, late, 'refused');
      for (let window = 1; window <= 3; window += 1) {
        for (let i = 0; i < 5; i += 1) await refuse(uid, day12(window * 10));
      }

      const error = await errorOf(beginPaidClassification(db, uid, day12(40)));

      expect(error.code).toBe('TOO_MANY_REFUSALS');
      const doc = await db.doc(`safetyRefusals/${uid}`).get();
      expect(doc.get('day')).toBe('2026-12-12');
      expect(doc.get('dayCount')).toBe(20);
      expect(late.day).toBe('2026-12-12');
    });

    it('a aprovação da atrasada devolve a vaga no dia em que ela foi contada', async () => {
      const uid = testUid();
      for (let i = 0; i < 4; i += 1) await refuse(uid, day12(0));
      const late = await beginPaidClassification(db, uid, lateDay11);
      expect((await db.doc(`safetyRefusals/${uid}`).get()).get('dayCount')).toBe(5);

      await finishPaidClassification(db, uid, late, 'allowed');

      const doc = await db.doc(`safetyRefusals/${uid}`).get();
      expect(doc.get('day')).toBe('2026-12-12');
      expect(doc.get('dayCount')).toBe(4);
      expect(doc.get('recent')).toHaveLength(4);
    });
  });

  it('guarda no máximo 5 horários no documento', async () => {
    const uid = testUid();
    for (let i = 0; i < 5; i += 1) await refuse(uid, at(i * 3));

    const recent = (await db.doc(`safetyRefusals/${uid}`).get()).get('recent') as number[];
    expect(recent.length).toBeLessThanOrEqual(5);
    expect(Math.min(...recent)).toBe(at(3).getTime());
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

  it('libera quando a mais antiga completa 10 minutos', async () => {
    const uid = testUid();
    for (let i = 0; i < 5; i += 1) await refuse(uid, NOW);
    await expect(beginPaidClassification(db, uid, at(9))).rejects.toThrow(HttpError);
    await expect(beginPaidClassification(db, uid, at(10))).resolves.toBeDefined();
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

  it('aprovação devolve a própria vaga', async () => {
    const uid = testUid();
    const slot = await beginPaidClassification(db, uid, NOW);
    for (let i = 0; i < 4; i += 1) await refuse(uid, at(1));
    await expect(beginPaidClassification(db, uid, at(1))).rejects.toThrow(HttpError);

    await finishPaidClassification(db, uid, slot, 'allowed');

    await expect(beginPaidClassification(db, uid, at(1))).resolves.toBeDefined();
  });

  it('aprovação de vaga que já saiu da janela não libera as novas', async () => {
    const uid = testUid();
    const slot = await beginPaidClassification(db, uid, NOW);
    for (let i = 0; i < 5; i += 1) await refuse(uid, at(10));

    await finishPaidClassification(db, uid, slot, 'allowed');

    await expect(beginPaidClassification(db, uid, at(10))).rejects.toThrow(HttpError);
  });

  it('simultâneas na janela móvel com vagas antigas: só completam até 5', async () => {
    const uid = testUid();
    for (let i = 0; i < 3; i += 1) await refuse(uid, NOW);

    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => beginPaidClassification(db, uid, at(9))),
    );

    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(2);
  }, 30_000);
});

import { Timestamp } from 'firebase-admin/firestore';
import { logger } from 'firebase-functions';
import type { GenerationResult } from '../openrouter/generation';
import {
  CONTENTION_TIMEOUT_MS,
  clearReservations,
  testDb,
  seedConversionRate,
  testUid,
} from '../testing/firestore';
import { creditTopUp, readWallet } from './credits';
import {
  LOOKUP_CONCURRENCY,
  markPendingCost,
  reconcileReservations,
  recordGenerationId,
  releaseReservation,
} from './reconciliation';
import { reserve, type Reservation } from './reservation';
import { settle } from './settlement';

const db = testDb();
const NOW = new Date('2026-12-02T12:00:00Z');
const MAX_ATTEMPTS = 10;

afterEach(() => {
  // Devolve o logger real mesmo quando uma asserção falha antes do fim do teste.
  vi.restoreAllMocks();
});

beforeEach(async () => {
  // A reconciliação varre a coleção `reservations` inteira; sem isto o teste
  // depende das sobras dos outros arquivos no emulador compartilhado.
  await clearReservations(db);
  await seedConversionRate(db, 'rate-1000', 1000);
});

async function openReservation(now = NOW): Promise<{ uid: string; requestId: string }> {
  const uid = testUid();
  const requestId = 'req-1';
  await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 1_000 });
  await reserve(db, {
    planId: 'free',
    uid,
    requestId,
    worstCaseNanoUsd: 600,
    alternatives: [],
    now,
  });
  return { uid, requestId };
}

function lookupReturning(byGeneration: Record<string, GenerationResult>) {
  return vi.fn((generationId: string) =>
    Promise.resolve(byGeneration[generationId] ?? ({ kind: 'no_data' } as const)),
  );
}

async function reservation(uid: string, requestId: string) {
  return (await db.doc(`reservations/${uid}_${requestId}`).get()).data();
}

describe('markPendingCost', () => {
  it('marca a reserva para a reconciliação, com o generationId e o texto entregue', async () => {
    const { uid, requestId } = await openReservation();

    await markPendingCost(db, { uid, requestId, generationId: 'gen-1', deliveredText: true });

    expect(await reservation(uid, requestId)).toMatchObject({
      status: 'pending_cost',
      generationId: 'gen-1',
      deliveredText: true,
    });
    expect(await readWallet(db, uid)).toMatchObject({ heldMicropoints: 600 });
  });
});

describe('recordGenerationId', () => {
  it('grava o generationId na reserva aberta, sem mudar o status', async () => {
    const { uid, requestId } = await openReservation();

    await recordGenerationId(db, { uid, requestId, generationId: 'gen-1' });

    expect(await reservation(uid, requestId)).toMatchObject({
      status: 'open',
      generationId: 'gen-1',
    });
  });

  it('não mexe em reserva que já saiu de open', async () => {
    const { uid, requestId } = await openReservation();
    await releaseReservation(db, { uid, requestId });

    await recordGenerationId(db, { uid, requestId, generationId: 'gen-1' });

    expect(await reservation(uid, requestId)).toMatchObject({
      status: 'released',
      generationId: null,
    });
  });

  it('a reserva aberta que venceu com generationId é acertada pelo custo, não liberada', async () => {
    const { uid, requestId } = await openReservation();
    await recordGenerationId(db, { uid, requestId, generationId: 'gen-1' });

    await reconcileReservations(db, {
      now: new Date(NOW.getTime() + 60 * 60_000),
      lookup: lookupReturning({
        'gen-1': {
          kind: 'cost',
          costNanoUsd: 200,
          model: 'm',
          tokensIn: 1,
          tokensOut: 1,
          finishReason: 'stop',
        },
      }),
      maxAttempts: MAX_ATTEMPTS,
    });

    expect((await reservation(uid, requestId))?.['status']).toBe('settled');
    expect((await readWallet(db, uid)).topupMicropoints).toBe(800);
  });
});

describe('releaseReservation', () => {
  it('devolve o bloqueio sem lançamento quando a chamada nem gerou custo', async () => {
    const { uid, requestId } = await openReservation();

    await releaseReservation(db, { uid, requestId });
    await releaseReservation(db, { uid, requestId });

    expect(await readWallet(db, uid)).toMatchObject({
      topupMicropoints: 1_000,
      heldMicropoints: 0,
    });
    expect(await reservation(uid, requestId)).toMatchObject({ status: 'released' });
    const ledger = await db.collection(`users/${uid}/ledger`).get();
    expect(ledger.docs.map((d) => d.id)).toEqual(['evt-1_top_up']);
  });
});

describe('reconcileReservations', () => {
  it('acerta a reserva pendente pelo total_cost do /generation', async () => {
    const { uid, requestId } = await openReservation();
    await markPendingCost(db, { uid, requestId, generationId: 'gen-ok', deliveredText: true });
    const lookup = lookupReturning({
      'gen-ok': {
        kind: 'cost',
        costNanoUsd: 450,
        model: 'google/gemini-2.5-flash-lite',
        tokensIn: 18,
        tokensOut: 70,
        finishReason: 'stop',
      },
    });

    await reconcileReservations(db, { now: NOW, lookup, maxAttempts: MAX_ATTEMPTS });

    expect(lookup).toHaveBeenCalledWith('gen-ok');
    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 550, heldMicropoints: 0 });
    expect(await reservation(uid, requestId)).toMatchObject({ status: 'settled' });
    const usage = await db.doc(`users/${uid}/ledger/${requestId}_usage`).get();
    expect(usage.data()).toMatchObject({
      amountMicropoints: -450,
      model: 'google/gemini-2.5-flash-lite',
      tokensIn: 18,
      tokensOut: 70,
    });
  });

  it('sem custo ainda (404): conta a tentativa e mantém o saldo bloqueado, sem cobrar zero', async () => {
    const { uid, requestId } = await openReservation();
    await markPendingCost(db, { uid, requestId, generationId: 'gen-404', deliveredText: true });
    const lookup = lookupReturning({});

    await reconcileReservations(db, { now: NOW, lookup, maxAttempts: MAX_ATTEMPTS });
    await reconcileReservations(db, { now: NOW, lookup, maxAttempts: MAX_ATTEMPTS });

    expect(await reservation(uid, requestId)).toMatchObject({
      status: 'pending_cost',
      attempts: 2,
    });
    expect(await readWallet(db, uid)).toMatchObject({
      topupMicropoints: 1_000,
      heldMicropoints: 600,
    });
    expect((await db.doc(`users/${uid}/ledger/${requestId}_usage`).get()).exists).toBe(false);
  });

  it('depois do limite de tentativas continua bloqueado e pendente (nunca vira zero)', async () => {
    const { uid, requestId } = await openReservation();
    await markPendingCost(db, { uid, requestId, generationId: 'gen-404', deliveredText: true });
    const lookup = lookupReturning({});

    for (let i = 0; i < 3; i++) {
      await reconcileReservations(db, { now: NOW, lookup, maxAttempts: 2 });
    }

    expect(await reservation(uid, requestId)).toMatchObject({
      status: 'pending_cost',
      attempts: 3,
    });
    expect(await readWallet(db, uid)).toMatchObject({ heldMicropoints: 600 });
  });

  // Duas rodadas no mesmo instante disputam a reserva de propósito.
  it(
    'rodadas simultâneas sem custo contam cada tentativa e alertam no limite',
    { timeout: CONTENTION_TIMEOUT_MS },
    async () => {
      const { uid, requestId } = await openReservation();
      const generationId = `gen-concorrente-${uid}`;
      await markPendingCost(db, { uid, requestId, generationId, deliveredText: true });
      const lookup = lookupReturning({});
      const errorLog = vi.spyOn(logger, 'error');

      await Promise.all([
        reconcileReservations(db, { now: NOW, lookup, maxAttempts: 2 }),
        reconcileReservations(db, { now: NOW, lookup, maxAttempts: 2 }),
      ]);

      expect(await reservation(uid, requestId)).toMatchObject({ attempts: 2 });
      expect(errorLog).toHaveBeenCalledWith(
        'billing.reconciliation_without_cost',
        expect.objectContaining({ generationId, attempts: 2 }),
      );
    },
  );

  it('não conta tentativa em reserva que outra rodada acertou no meio', async () => {
    const { uid, requestId } = await openReservation();
    const generationId = `gen-acertada-${uid}`;
    await markPendingCost(db, { uid, requestId, generationId, deliveredText: true });
    const lookup = vi.fn(async (id: string): Promise<GenerationResult> => {
      if (id === generationId) {
        await settle(db, {
          uid,
          requestId,
          costNanoUsd: 450,
          model: 'google/gemini-2.5-flash-lite',
          tokensIn: 18,
          tokensOut: 70,
          finishReason: 'stop',
          deliveredText: true,
        });
      }
      return { kind: 'no_data' };
    });

    await reconcileReservations(db, { now: NOW, lookup, maxAttempts: MAX_ATTEMPTS });

    expect(await reservation(uid, requestId)).toMatchObject({ status: 'settled', attempts: 0 });
  });

  it('estorna a resposta vazia descoberta na reconciliação', async () => {
    const { uid, requestId } = await openReservation();
    await markPendingCost(db, {
      uid,
      requestId,
      generationId: 'gen-empty',
      deliveredText: false,
    });
    const lookup = lookupReturning({
      'gen-empty': {
        kind: 'cost',
        costNanoUsd: 300,
        model: 'deepseek/deepseek-v4-flash',
        tokensIn: 93,
        tokensOut: 64,
        finishReason: 'length',
      },
    });

    await reconcileReservations(db, { now: NOW, lookup, maxAttempts: MAX_ATTEMPTS });

    expect(await readWallet(db, uid)).toMatchObject({
      topupMicropoints: 1_000,
      heldMicropoints: 0,
    });
    expect((await db.doc(`users/${uid}/ledger/${requestId}_refund`).get()).exists).toBe(true);
  });

  it('estorna na reconciliação a imagem não entregue marcada para estorno (#126)', async () => {
    const { uid, requestId } = await openReservation();
    await markPendingCost(db, {
      uid,
      requestId,
      generationId: 'gen-image',
      deliveredText: false,
      refund: true,
    });
    expect(await reservation(uid, requestId)).toMatchObject({ refundOnSettle: true });
    const lookup = lookupReturning({
      'gen-image': {
        kind: 'cost',
        costNanoUsd: 300,
        model: 'google/gemini-3.1-flash-lite-image',
        tokensIn: 20,
        tokensOut: 1290,
        finishReason: 'stop',
      },
    });

    await reconcileReservations(db, { now: NOW, lookup, maxAttempts: MAX_ATTEMPTS });

    expect(await readWallet(db, uid)).toMatchObject({
      topupMicropoints: 1_000,
      heldMicropoints: 0,
    });
    expect((await db.doc(`users/${uid}/ledger/${requestId}_refund`).get()).exists).toBe(true);
  });

  it('libera a reserva aberta vencida sem generationId (a chamada nem começou)', async () => {
    const { uid, requestId } = await openReservation(new Date('2026-12-01T00:00:00Z'));
    const lookup = lookupReturning({});

    await reconcileReservations(db, { now: NOW, lookup, maxAttempts: MAX_ATTEMPTS });

    expect(await reservation(uid, requestId)).toMatchObject({ status: 'released' });
    expect(await readWallet(db, uid)).toMatchObject({ heldMicropoints: 0 });
  });

  it('não mexe na reserva aberta dentro do prazo', async () => {
    const { uid, requestId } = await openReservation();
    const lookup = lookupReturning({});

    await reconcileReservations(db, { now: NOW, lookup, maxAttempts: MAX_ATTEMPTS });

    expect(await reservation(uid, requestId)).toMatchObject({ status: 'open' });
    expect(await readWallet(db, uid)).toMatchObject({ heldMicropoints: 600 });
  });
});

describe('reconcileReservations com 100+ reservas presas (#79)', () => {
  /** Uma consulta da reconciliação (o lote antigo de 100). */
  const STUCK = 100;
  const EXPIRED_AT = Timestamp.fromDate(new Date('2026-12-01T00:00:00Z'));

  // Não deixa as centenas de reservas presas no emulador para os outros arquivos.
  afterAll(() => clearReservations(db));

  /**
   * Grava reservas sem custo que nunca chega, com ids (`a-presa-...`) que vêm
   * antes dos `test-...` das reconciliáveis na ordem padrão do Firestore.
   */
  async function seedStuck(
    status: 'pending_cost' | 'open',
    attempts: number,
    prefix = 'a-presa',
  ): Promise<string[]> {
    const batch = db.batch();
    const ids: string[] = [];
    for (let i = 0; i < STUCK; i++) {
      const uid = `${prefix}-${String(i).padStart(3, '0')}`;
      const stuck: Reservation = {
        uid,
        requestId: 'req-1',
        heldMicropoints: 600,
        worstCaseNanoUsd: 600,
        conversionRateId: 'rate-1000',
        pointsPerUsd: 1000,
        status,
        generationId: `gen-${uid}`,
        deliveredText: status === 'pending_cost' ? true : null,
        attempts,
        expiresAt: EXPIRED_AT,
      };
      batch.create(db.doc(`reservations/${uid}_req-1`), stuck);
      ids.push(stuck.generationId as string);
    }
    await batch.commit();
    return ids;
  }

  const COST: GenerationResult = {
    kind: 'cost',
    costNanoUsd: 450,
    model: 'm',
    tokensIn: 1,
    tokensOut: 1,
    finishReason: 'stop',
  };
  const LATER = new Date(NOW.getTime() + 60 * 60_000);

  it('acerta a pendente que vem depois de 100 pendentes já sem custo', async () => {
    await seedStuck('pending_cost', 3);
    const { uid, requestId } = await openReservation();
    await markPendingCost(db, { uid, requestId, generationId: 'gen-ok', deliveredText: true });

    await reconcileReservations(db, {
      now: NOW,
      lookup: lookupReturning({ 'gen-ok': COST }),
      maxAttempts: MAX_ATTEMPTS,
    });

    expect(await reservation(uid, requestId)).toMatchObject({ status: 'settled' });
    expect(await readWallet(db, uid)).toMatchObject({ heldMicropoints: 0 });
  });

  it('acerta e libera as abertas vencidas que vêm depois de 100 vencidas sem custo', async () => {
    await seedStuck('open', 3);
    const withGeneration = await openReservation();
    await recordGenerationId(db, { ...withGeneration, generationId: 'gen-ok' });
    const withoutGeneration = await openReservation();

    await reconcileReservations(db, {
      now: LATER,
      lookup: lookupReturning({ 'gen-ok': COST }),
      maxAttempts: MAX_ATTEMPTS,
    });

    expect(await reservation(withGeneration.uid, withGeneration.requestId)).toMatchObject({
      status: 'settled',
    });
    expect(await reservation(withoutGeneration.uid, withoutGeneration.requestId)).toMatchObject({
      status: 'released',
    });
  });

  it('a rodada seguinte alcança a reserva nova mesmo com 100 presas recém-chegadas', async () => {
    await seedStuck('pending_cost', 0);
    const { uid, requestId } = await openReservation();
    await markPendingCost(db, { uid, requestId, generationId: 'gen-ok', deliveredText: true });
    const options = {
      now: NOW,
      lookup: lookupReturning({ 'gen-ok': COST }),
      maxAttempts: MAX_ATTEMPTS,
    };

    await reconcileReservations(db, options);
    await reconcileReservations(db, options);

    expect(await reservation(uid, requestId)).toMatchObject({ status: 'settled' });
  });

  it('consulta que falha também conta tentativa e não prende o lote', async () => {
    const failing = new Set(await seedStuck('pending_cost', 0));
    const { uid, requestId } = await openReservation();
    await markPendingCost(db, { uid, requestId, generationId: 'gen-ok', deliveredText: true });
    const lookup = vi.fn((generationId: string): Promise<GenerationResult> => {
      if (failing.has(generationId)) {
        return Promise.reject(new Error('GET /generation respondeu 500.'));
      }
      return Promise.resolve(generationId === 'gen-ok' ? COST : { kind: 'no_data' });
    });
    const options = { now: NOW, lookup, maxAttempts: MAX_ATTEMPTS };
    const errorLog = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    await reconcileReservations(db, options);
    await reconcileReservations(db, options);

    expect(errorLog).toHaveBeenCalledWith('billing.reconciliation_failed', {
      requestId: 'req-1',
    });
    expect(await reservation(uid, requestId)).toMatchObject({ status: 'settled' });
    // Falhou nas duas rodadas: segue pendente, com as duas tentativas contadas.
    expect(await reservation('a-presa-000', 'req-1')).toMatchObject({
      status: 'pending_cost',
      attempts: 2,
    });
  });

  it('a rodada seguinte alcança a aberta vencida mesmo com 100 vencidas recém-chegadas', async () => {
    await seedStuck('open', 0);
    const withGeneration = await openReservation();
    await recordGenerationId(db, { ...withGeneration, generationId: 'gen-ok' });
    const options = {
      now: LATER,
      lookup: lookupReturning({ 'gen-ok': COST }),
      maxAttempts: MAX_ATTEMPTS,
    };

    await reconcileReservations(db, options);
    await reconcileReservations(db, options);

    expect(await reservation(withGeneration.uid, withGeneration.requestId)).toMatchObject({
      status: 'settled',
    });
  });

  it('consulta que falha nas abertas vencidas conta tentativa e não prende o lote', async () => {
    const failing = new Set(await seedStuck('open', 0));
    const withGeneration = await openReservation();
    await recordGenerationId(db, { ...withGeneration, generationId: 'gen-ok' });
    const lookup = vi.fn((generationId: string): Promise<GenerationResult> => {
      if (failing.has(generationId)) {
        return Promise.reject(new Error('GET /generation respondeu 500.'));
      }
      return Promise.resolve(generationId === 'gen-ok' ? COST : { kind: 'no_data' });
    });
    const options = { now: LATER, lookup, maxAttempts: MAX_ATTEMPTS };
    vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    await reconcileReservations(db, options);
    await reconcileReservations(db, options);

    expect(await reservation(withGeneration.uid, withGeneration.requestId)).toMatchObject({
      status: 'settled',
    });
    // Falhou nas duas rodadas: segue aberta e bloqueada, nunca liberada.
    expect(await reservation('a-presa-000', 'req-1')).toMatchObject({
      status: 'open',
      attempts: 2,
    });
  });
});

describe('reconcileReservations: lotes independentes e concorrência limitada (#79)', () => {
  const STUCK = 100;
  const EXPIRED_AT = Timestamp.fromDate(new Date('2026-12-01T00:00:00Z'));
  const LATER = new Date(NOW.getTime() + 60 * 60_000);
  const COST: GenerationResult = {
    kind: 'cost',
    costNanoUsd: 450,
    model: 'm',
    tokensIn: 1,
    tokensOut: 1,
    finishReason: 'stop',
  };

  afterAll(() => clearReservations(db));

  async function seedStuck(
    status: 'pending_cost' | 'open',
    prefix: string,
    attempts = 0,
  ): Promise<Set<string>> {
    const batch = db.batch();
    const ids = new Set<string>();
    for (let i = 0; i < STUCK; i++) {
      const uid = `${prefix}-${String(i).padStart(3, '0')}`;
      const stuck: Reservation = {
        uid,
        requestId: 'req-1',
        heldMicropoints: 600,
        worstCaseNanoUsd: 600,
        conversionRateId: 'rate-1000',
        pointsPerUsd: 1000,
        status,
        generationId: `gen-${uid}`,
        deliveredText: status === 'pending_cost' ? true : null,
        attempts,
        expiresAt: EXPIRED_AT,
      };
      batch.create(db.doc(`reservations/${uid}_req-1`), stuck);
      ids.add(`gen-${uid}`);
    }
    await batch.commit();
    return ids;
  }

  /** Consulta que só responde quando o teste soltar (`release`). */
  function gate() {
    let release: (result: GenerationResult) => void = () => undefined;
    const promise = new Promise<GenerationResult>((resolve) => {
      release = resolve;
    });
    return { promise, release };
  }

  /** Resolve quando a reserva chega ao status, pelo listener do Firestore. */
  function statusReached(uid: string, requestId: string, status: string): Promise<void> {
    return new Promise((resolve, reject) => {
      const unsubscribe = db.doc(`reservations/${uid}_${requestId}`).onSnapshot((snapshot) => {
        if (snapshot.get('status') === status) {
          unsubscribe();
          resolve();
        }
      }, reject);
    });
  }

  it('acerta e libera as abertas vencidas enquanto as pendentes estão penduradas', async () => {
    const hanging = await seedStuck('pending_cost', 'a-pendurada');
    const withGeneration = await openReservation();
    await recordGenerationId(db, { ...withGeneration, generationId: 'gen-ok' });
    const withoutGeneration = await openReservation();
    const pendingLookup = gate();
    const lookup = vi.fn((generationId: string) =>
      hanging.has(generationId) ? pendingLookup.promise : Promise.resolve(COST),
    );

    const run = reconcileReservations(db, { now: LATER, lookup, maxAttempts: MAX_ATTEMPTS });
    await Promise.all([
      statusReached(withGeneration.uid, withGeneration.requestId, 'settled'),
      statusReached(withoutGeneration.uid, withoutGeneration.requestId, 'released'),
    ]);
    pendingLookup.release({ kind: 'no_data' });
    await run;

    expect(await reservation('a-pendurada-000', 'req-1')).toMatchObject({
      status: 'pending_cost',
      attempts: 1,
    });
  });

  it('libera a aberta vencida sem generationId sem esperar consulta externa', async () => {
    // Já tentadas uma vez: a reserva nova entra no lote de 100 antes delas.
    const hanging = await seedStuck('open', 'a-pendurada', 1);
    const withoutGeneration = await openReservation();
    const expiredLookup = gate();
    const lookup = vi.fn((generationId: string) =>
      hanging.has(generationId) ? expiredLookup.promise : Promise.resolve(COST),
    );

    const run = reconcileReservations(db, { now: LATER, lookup, maxAttempts: MAX_ATTEMPTS });
    await statusReached(withoutGeneration.uid, withoutGeneration.requestId, 'released');
    expiredLookup.release({ kind: 'no_data' });
    await run;

    expect(await readWallet(db, withoutGeneration.uid)).toMatchObject({ heldMicropoints: 0 });
  });

  it('consulta no máximo LOOKUP_CONCURRENCY reservas por lote ao mesmo tempo', async () => {
    const pending = await seedStuck('pending_cost', 'a-pendente');
    await seedStuck('open', 'b-vencida');
    let inFlight = { pending: 0, expired: 0 };
    let peak = { pending: 0, expired: 0, total: 0 };
    const lookup = vi.fn(async (generationId: string): Promise<GenerationResult> => {
      const lot = pending.has(generationId) ? 'pending' : 'expired';
      inFlight = { ...inFlight, [lot]: inFlight[lot] + 1 };
      peak = {
        pending: Math.max(peak.pending, inFlight.pending),
        expired: Math.max(peak.expired, inFlight.expired),
        total: Math.max(peak.total, inFlight.pending + inFlight.expired),
      };
      // Cede a vez para as outras consultas começarem antes desta terminar.
      await new Promise((resolve) => setImmediate(resolve));
      inFlight = { ...inFlight, [lot]: inFlight[lot] - 1 };
      return { kind: 'no_data' };
    });

    await reconcileReservations(db, { now: LATER, lookup, maxAttempts: MAX_ATTEMPTS });

    expect(lookup).toHaveBeenCalledTimes(2 * STUCK);
    expect(peak).toEqual({
      pending: LOOKUP_CONCURRENCY,
      expired: LOOKUP_CONCURRENCY,
      total: 2 * LOOKUP_CONCURRENCY,
    });
  });

  it('usa um pool pequeno, para não esbarrar no rate limit da OpenRouter', () => {
    expect(LOOKUP_CONCURRENCY).toBe(5);
  });
});

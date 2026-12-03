import { logger } from 'firebase-functions';
import type { GenerationResult } from '../openrouter/generation';
import { testDb, seedConversionRate, testUid } from '../testing/firestore';
import { creditTopUp, readWallet } from './credits';
import { releaseReservation, markPendingCost, reconcileReservations } from './reconciliation';
import { reserve } from './reservation';
import { settle } from './settlement';

const db = testDb();
const NOW = new Date('2026-12-02T12:00:00Z');
const MAX_ATTEMPTS = 10;

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

async function openReservation(now = NOW): Promise<{ uid: string; requestId: string }> {
  const uid = testUid();
  const requestId = 'req-1';
  await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 1_000 });
  await reserve(db, { uid, requestId, worstCaseNanoUsd: 600, alternatives: [], now });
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

  it('rodadas simultâneas sem custo contam cada tentativa e alertam no limite', async () => {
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
    errorLog.mockRestore();
  });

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

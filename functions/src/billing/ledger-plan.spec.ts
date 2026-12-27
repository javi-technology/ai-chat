import { FieldValue } from 'firebase-admin/firestore';
import type { PlanId } from '@ai-chat/shared';
import { clearReservations, seedConversionRate, testDb, testUid } from '../testing/firestore';
import { creditTopUp } from './credits';
import { markPendingCost, reconcileReservations } from './reconciliation';
import { reserve } from './reservation';
import { settle, type SettlementInput } from './settlement';

/**
 * Plano do usuário no custo (#130): a reserva guarda o plano do momento da
 * operação e o acerto o copia para o ledger. Reserva anterior ao campo vira
 * "sem dado" (`null`), nunca Free suposto.
 */
const db = testDb();
const NOW = new Date('2026-12-02T12:00:00Z');
const REQUEST_ID = 'req-1';

beforeEach(async () => {
  // A reconciliação varre a coleção `reservations` inteira.
  await clearReservations(db);
  await seedConversionRate(db, 'rate-1000', 1000);
});

async function reserveWith(planId: PlanId): Promise<string> {
  const uid = testUid();
  await db.doc(`users/${uid}`).set({ planId });
  await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 1_000 });
  await reserve(db, {
    uid,
    requestId: REQUEST_ID,
    planId,
    worstCaseNanoUsd: 600,
    alternatives: [],
    now: NOW,
  });
  return uid;
}

/** Reserva gravada antes da #130: sem o campo. */
async function legacyReservation(profilePlan: PlanId): Promise<string> {
  const uid = await reserveWith(profilePlan);
  await db.doc(`reservations/${uid}_${REQUEST_ID}`).update({ planId: FieldValue.delete() });
  return uid;
}

function settlement(uid: string, extra: Partial<SettlementInput> = {}): SettlementInput {
  return {
    uid,
    requestId: REQUEST_ID,
    costNanoUsd: 400,
    model: 'served/model',
    tokensIn: 20,
    tokensOut: 4,
    finishReason: 'stop',
    deliveredText: true,
    now: NOW,
    ...extra,
  };
}

async function entry(uid: string, type: 'usage' | 'refund' | 'top_up', id = REQUEST_ID) {
  return (await db.doc(`users/${uid}/ledger/${id}_${type}`).get()).data();
}

function reconcile() {
  return reconcileReservations(db, {
    now: NOW,
    lookup: () =>
      Promise.resolve({
        kind: 'cost',
        costNanoUsd: 450,
        model: 'served/model',
        tokensIn: 18,
        tokensOut: 70,
        finishReason: 'stop',
      }),
    maxAttempts: 10,
  });
}

describe('plano do usuário no custo (#130)', () => {
  it.each(['free', 'plus', 'pro'] as const)(
    'a reserva e o consumo guardam o plano %s',
    async (planId) => {
      const uid = await reserveWith(planId);
      expect((await db.doc(`reservations/${uid}_${REQUEST_ID}`).get()).get('planId')).toBe(planId);

      await settle(db, settlement(uid));

      expect(await entry(uid, 'usage')).toMatchObject({ costNanoUsd: 400, planId });
    },
  );

  it('o estorno guarda o mesmo plano do consumo', async () => {
    const uid = await reserveWith('plus');

    await settle(db, settlement(uid, { refund: true }));

    expect(await entry(uid, 'usage')).toMatchObject({ planId: 'plus' });
    expect(await entry(uid, 'refund')).toMatchObject({ amountMicropoints: 400, planId: 'plus' });
  });

  it('a troca de plano antes do acerto não muda o plano do lançamento', async () => {
    const uid = await reserveWith('pro');
    await db.doc(`users/${uid}`).update({ planId: 'free' });

    await settle(db, settlement(uid));

    expect(await entry(uid, 'usage')).toMatchObject({ planId: 'pro' });
  });

  it('a reconciliação usa o plano da reserva, não o atual, no consumo e no estorno', async () => {
    const uid = await reserveWith('plus');
    await markPendingCost(db, {
      uid,
      requestId: REQUEST_ID,
      generationId: 'gen-1',
      deliveredText: false,
      refund: true,
    });
    await db.doc(`users/${uid}`).update({ planId: 'pro' });

    await reconcile();

    expect(await entry(uid, 'usage')).toMatchObject({ costNanoUsd: 450, planId: 'plus' });
    expect(await entry(uid, 'refund')).toMatchObject({ planId: 'plus' });
  });

  describe('reserva anterior ao campo: sem dado (null), nunca Free nem o plano atual', () => {
    it('no acerto e no estorno', async () => {
      const uid = await legacyReservation('pro');

      await settle(db, settlement(uid, { refund: true }));

      expect((await entry(uid, 'usage'))?.['planId']).toBeNull();
      expect((await entry(uid, 'refund'))?.['planId']).toBeNull();
    });

    it('na reconciliação', async () => {
      const uid = await legacyReservation('plus');
      await markPendingCost(db, {
        uid,
        requestId: REQUEST_ID,
        generationId: 'gen-1',
        deliveredText: true,
      });

      await reconcile();

      const usage = await entry(uid, 'usage');
      expect(usage).toMatchObject({ costNanoUsd: 450 });
      expect(usage?.['planId']).toBeNull();
    });
  });

  it('lançamento que não é custo de inferência não ganha o campo', async () => {
    const uid = await reserveWith('plus');

    expect(await entry(uid, 'top_up', 'evt-1')).not.toHaveProperty('planId');
  });
});

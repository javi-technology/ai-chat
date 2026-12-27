import { testDb, seedConversionRate, testUid } from '../testing/firestore';
import { creditAllowance, creditTopUp, readWallet } from './credits';
import { markPendingCost, reconcileReservations } from './reconciliation';
import { reserve, worstCaseSpendNanoUsd, type ReservationFallback } from './reservation';
import { settle } from './settlement';

const db = testDb();
const NOW = new Date('2026-12-02T12:00:00Z');

// Fator 1000 pontos/USD: 1 nUSD = 1 microponto.
beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

function fallback(name: string, worstCaseNanoUsd: number, absorbedNanoUsd = 0) {
  return { model: `vendor/${name}`, worstCaseNanoUsd, absorbedNanoUsd };
}

async function reserveWith(balance: number, fallbacks: readonly ReservationFallback[]) {
  const uid = testUid();
  await creditTopUp(db, { uid, eventId: 'evt', micropoints: balance });
  const reservation = await reserve(db, {
    uid,
    requestId: 'req-1',
    planId: 'plus',
    worstCaseNanoUsd: 600,
    absorbedNanoUsd: 100,
    fallbacks,
    alternatives: [],
    now: NOW,
  });
  return { uid, reservation };
}

const names = (fallbacks: readonly { model: string }[] | undefined) =>
  (fallbacks ?? []).map((item) => item.model);

describe('reserva com modelos reserva (#131)', () => {
  it('bloqueia o pior caso do mais caro da lista', async () => {
    const { uid, reservation } = await reserveWith(1_000, [fallback('a', 500), fallback('b', 900)]);

    expect(names(reservation.fallbacks)).toEqual(['vendor/a', 'vendor/b']);
    expect(reservation).toMatchObject({ heldMicropoints: 900, worstCaseNanoUsd: 900 });
    expect((await readWallet(db, uid)).heldMicropoints).toBe(900);
  });

  it('reserva o do modelo pedido quando ele é o mais caro', async () => {
    const { reservation } = await reserveWith(1_000, [fallback('a', 100)]);

    expect(reservation.heldMicropoints).toBe(600);
  });

  it('alternativa que não cabe no saldo sai da lista e a seguinte entra, sem 402', async () => {
    const { reservation } = await reserveWith(700, [
      fallback('cara', 701),
      fallback('exata', 700),
      fallback('barata', 300),
    ]);

    expect(names(reservation.fallbacks)).toEqual(['vendor/exata', 'vendor/barata']);
    expect(reservation.heldMicropoints).toBe(700);
  });

  it('no máximo duas alternativas, na ordem recebida', async () => {
    const { reservation } = await reserveWith(1_000, [
      fallback('a', 100),
      fallback('b', 200),
      fallback('c', 900),
    ]);

    expect(names(reservation.fallbacks)).toEqual(['vendor/a', 'vendor/b']);
    expect(reservation.heldMicropoints).toBe(600);
  });

  it('nenhuma cabe: segue só com o modelo pedido', async () => {
    const { reservation } = await reserveWith(600, [fallback('cara', 601)]);

    expect(reservation.fallbacks).toBeUndefined();
    expect(reservation.heldMicropoints).toBe(600);
  });

  it('alternativa mais barata não evita o 402 do modelo pedido', async () => {
    await expect(reserveWith(599, [fallback('barata', 1)])).rejects.toMatchObject({
      status: 402,
      code: 'INSUFFICIENT_BALANCE',
    });
  });

  it('o acerto absorve a política no preço do modelo que respondeu', async () => {
    const { uid } = await reserveWith(1_000, [fallback('a', 900, 250)]);

    await settle(db, {
      uid,
      requestId: 'req-1',
      costNanoUsd: 500,
      model: 'vendor/a-20261007',
      tokensIn: 1,
      tokensOut: 1,
      finishReason: 'stop',
      deliveredText: true,
      now: NOW,
    });

    expect((await db.doc(`users/${uid}/ledger/req-1_usage`).get()).data()).toMatchObject({
      model: 'vendor/a-20261007',
      costNanoUsd: 500,
      absorbedNanoUsd: 250,
      planId: 'plus',
      amountMicropoints: -250,
    });
    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 750, heldMicropoints: 0 });
  });

  it('respondeu o modelo pedido: vale a parte absorvida dele', async () => {
    const { uid } = await reserveWith(1_000, [fallback('a', 900, 250)]);

    await settle(db, {
      uid,
      requestId: 'req-1',
      costNanoUsd: 500,
      model: 'vendor/pedido',
      tokensIn: 1,
      tokensOut: 1,
      finishReason: 'stop',
      deliveredText: true,
      now: NOW,
    });

    expect((await readWallet(db, uid)).topupMicropoints).toBe(600);
  });

  it('a reconciliação também acerta pelo modelo que respondeu', async () => {
    const { uid } = await reserveWith(1_000, [fallback('a', 900, 250)]);
    await markPendingCost(db, {
      uid,
      requestId: 'req-1',
      generationId: 'gen-reserva',
      deliveredText: false,
    });

    await reconcileReservations(db, {
      lookup: (id) =>
        Promise.resolve(
          id === 'gen-reserva'
            ? {
                kind: 'cost',
                costNanoUsd: 500,
                model: 'vendor/a',
                tokensIn: 1,
                tokensOut: 1,
                finishReason: 'stop',
              }
            : { kind: 'no_data' },
        ),
      maxAttempts: 3,
      now: NOW,
    });

    expect((await db.doc(`users/${uid}/ledger/req-1_usage`).get()).data()).toMatchObject({
      model: 'vendor/a',
      absorbedNanoUsd: 250,
      planId: 'plus',
    });
  });
});

describe('modelos reserva com o limite diário (#132)', () => {
  it('só com o saldo pago, a franquia do dia não sustenta a alternativa mais cara', async () => {
    const uid = testUid();
    await creditAllowance(db, {
      uid,
      periodId: '2026-12-02',
      allowanceNanoUsd: 1_000,
      now: NOW,
    });
    await creditTopUp(db, { uid, eventId: 'evt', micropoints: 700 });
    const reservation = await reserve(db, {
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd: 600,
      fallbacks: [fallback('cara', 701), fallback('barata', 700)],
      paidOnly: true,
      planId: 'free',
      alternatives: [],
      now: NOW,
    });

    expect(names(reservation.fallbacks)).toEqual(['vendor/barata']);
    expect(reservation).toMatchObject({ heldMicropoints: 700, paidOnly: true });
  });

  it('o pior caso do gasto do dia usa a maior parte absorvida entre os modelos', async () => {
    const { reservation } = await reserveWith(1_000, [fallback('a', 900, 250)]);

    expect(worstCaseSpendNanoUsd(reservation)).toBe(900 + 250);
  });
});

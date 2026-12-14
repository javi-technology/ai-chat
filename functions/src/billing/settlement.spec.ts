import { testDb, seedConversionRate, ledgerSum, testUid } from '../testing/firestore';
import { settle, type SettlementInput } from './settlement';
import { creditAllowance, creditTopUp, readWallet } from './credits';
import { reserve } from './reservation';

const db = testDb();
const NOW = new Date('2026-12-02T12:00:00Z');

// Fator 1000 pontos/USD: 1 nUSD = 1 microponto.
beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

interface Scenario {
  allowance?: number;
  topUp?: number;
  reservation: number;
  /** Parte do custo absorvida pelo produto (política do sistema, #57). */
  absorbed?: number;
}

async function prepareReservation({
  allowance = 0,
  topUp = 0,
  reservation,
  absorbed,
}: Scenario): Promise<string> {
  const uid = testUid();
  if (allowance > 0) {
    await creditAllowance(db, { uid, periodId: '2026-12-02', allowanceNanoUsd: allowance });
  }
  if (topUp > 0) {
    await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: topUp });
  }
  await reserve(db, {
    uid,
    requestId: 'req-1',
    worstCaseNanoUsd: reservation,
    ...(absorbed === undefined ? {} : { absorbedNanoUsd: absorbed }),
    alternatives: [],
    now: NOW,
  });
  return uid;
}

function settlement(uid: string, extra: Partial<SettlementInput> = {}): SettlementInput {
  return {
    uid,
    requestId: 'req-1',
    costNanoUsd: 400,
    model: 'meta-llama/llama-3.1-8b-instruct',
    tokensIn: 20,
    tokensOut: 4,
    finishReason: 'stop',
    deliveredText: true,
    ...extra,
  };
}

describe('settle', () => {
  it('desconta do débito a parte absorvida pelo produto (política do sistema, #57)', async () => {
    const uid = await prepareReservation({ topUp: 1_000, reservation: 600, absorbed: 150 });

    await settle(db, settlement(uid, { costNanoUsd: 400 }));

    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 750,
      heldMicropoints: 0,
    });
    const usage = await db.doc(`users/${uid}/ledger/req-1_usage`).get();
    expect(usage.data()).toMatchObject({
      amountMicropoints: -250,
      costNanoUsd: 400,
      absorbedNanoUsd: 150,
    });
  });

  it('parte absorvida maior que o custo real: o usuário não paga nada', async () => {
    const uid = await prepareReservation({ topUp: 1_000, reservation: 600, absorbed: 500 });

    await settle(db, settlement(uid, { costNanoUsd: 400 }));

    expect((await readWallet(db, uid)).topupMicropoints).toBe(1_000);
    const usage = await db.doc(`users/${uid}/ledger/req-1_usage`).get();
    expect(usage.data()).toMatchObject({ amountMicropoints: 0, absorbedNanoUsd: 400 });
  });

  it('debita o custo real, devolve a diferença da reserva e grava o consumo', async () => {
    const uid = await prepareReservation({ topUp: 1_000, reservation: 600 });

    await settle(db, settlement(uid));

    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 600,
      heldMicropoints: 0,
    });
    const usage = await db.doc(`users/${uid}/ledger/req-1_usage`).get();
    expect(usage.data()).toMatchObject({
      uid,
      type: 'usage',
      requestId: 'req-1',
      amountMicropoints: -400,
      franchiseMicropoints: 0,
      topupMicropoints: -400,
      costNanoUsd: 400,
      conversionRateId: 'rate-1000',
      pointsPerUsd: 1000,
      model: 'meta-llama/llama-3.1-8b-instruct',
      tokensIn: 20,
      tokensOut: 4,
    });
    const reservation = await db.doc(`reservations/${uid}_req-1`).get();
    expect(reservation.data()).toMatchObject({ status: 'settled', costNanoUsd: 400 });
  });

  it('grava os tokens de raciocínio no consumo; sem dado fica null, nunca zero', async () => {
    const withReasoning = await prepareReservation({ topUp: 1_000, reservation: 600 });
    const withoutReasoning = await prepareReservation({ topUp: 1_000, reservation: 600 });

    await settle(db, settlement(withReasoning, { reasoningTokens: 12 }));
    await settle(db, settlement(withoutReasoning));

    const ledger = (uid: string) => db.doc(`users/${uid}/ledger/req-1_usage`).get();
    expect((await ledger(withReasoning)).get('reasoningTokens')).toBe(12);
    expect((await ledger(withoutReasoning)).get('reasoningTokens')).toBeNull();
  });

  it('usa o fator gravado na reserva, mesmo que o vigente mude antes do acerto', async () => {
    const uid = await prepareReservation({ topUp: 10_000, reservation: 600 });
    await seedConversionRate(db, 'rate-2000', 2000);

    await settle(db, settlement(uid));

    const usage = await db.doc(`users/${uid}/ledger/req-1_usage`).get();
    expect(usage.data()).toMatchObject({
      amountMicropoints: -400,
      conversionRateId: 'rate-1000',
      pointsPerUsd: 1000,
    });
  });

  it('gasta a franquia antes da recarga', async () => {
    const uid = await prepareReservation({ allowance: 300, topUp: 1_000, reservation: 600 });

    await settle(db, settlement(uid, { costNanoUsd: 500 }));

    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 800,
      heldMicropoints: 0,
    });
    const usage = await db.doc(`users/${uid}/ledger/req-1_usage`).get();
    expect(usage.data()).toMatchObject({
      amountMicropoints: -500,
      franchiseMicropoints: -300,
      topupMicropoints: -200,
    });
  });

  it('cobra o real acima da reserva e deixa o saldo de franquia negativo', async () => {
    const uid = await prepareReservation({ allowance: 100, reservation: 100 });

    await settle(db, settlement(uid, { costNanoUsd: 150 }));

    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: -50,
      topupMicropoints: 0,
      heldMicropoints: 0,
    });
  });

  it('é idempotente por requestId: repetir o acerto não muda o saldo', async () => {
    const uid = await prepareReservation({ topUp: 1_000, reservation: 600 });

    await settle(db, settlement(uid));
    await settle(db, settlement(uid));

    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 600, heldMicropoints: 0 });
    expect(await ledgerSum(db, uid)).toBe(600);
  });

  it('acertos simultâneos do mesmo requestId geram um só consumo', async () => {
    const uid = await prepareReservation({ topUp: 1_000, reservation: 600 });

    await Promise.all([
      settle(db, settlement(uid)),
      settle(db, settlement(uid)),
      settle(db, settlement(uid)),
    ]);

    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 600, heldMicropoints: 0 });
    const ledger = await db.collection(`users/${uid}/ledger`).get();
    expect(ledger.docs.map((d) => d.id).sort()).toEqual(['evt-1_top_up', 'req-1_usage']);
  }, 60_000);

  it('estorna integralmente a resposta vazia (raciocínio consumiu todo o max_tokens)', async () => {
    const uid = await prepareReservation({ allowance: 300, topUp: 1_000, reservation: 600 });

    await settle(
      db,
      settlement(uid, { costNanoUsd: 500, finishReason: 'length', deliveredText: false }),
    );

    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 300,
      topupMicropoints: 1_000,
      heldMicropoints: 0,
    });
    const refund = await db.doc(`users/${uid}/ledger/req-1_refund`).get();
    expect(refund.data()).toMatchObject({
      type: 'refund',
      requestId: 'req-1',
      amountMicropoints: 500,
      franchiseMicropoints: 300,
      topupMicropoints: 200,
      costNanoUsd: 500,
      model: 'meta-llama/llama-3.1-8b-instruct',
    });
    expect((await db.doc(`users/${uid}/ledger/req-1_usage`).get()).exists).toBe(true);
    expect(await ledgerSum(db, uid)).toBe(1_300);
  });

  it('estorna integralmente quando pedido (conversão de imagem que falhou, #85)', async () => {
    const uid = await prepareReservation({ topUp: 1_000, reservation: 600 });

    await settle(db, settlement(uid, { costNanoUsd: 500, refund: true }));

    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 1_000,
      heldMicropoints: 0,
    });
    const refund = await db.doc(`users/${uid}/ledger/req-1_refund`).get();
    expect(refund.data()).toMatchObject({
      type: 'refund',
      amountMicropoints: 500,
      costNanoUsd: 500,
    });
    expect((await db.doc(`users/${uid}/ledger/req-1_usage`).get()).exists).toBe(true);
    expect(await ledgerSum(db, uid)).toBe(1_000);
  });

  it.each([
    ['length', true],
    ['stop', false],
    [null, false],
  ])(
    'não estorna com finish_reason %s e texto entregue = %s',
    async (finishReason, deliveredText) => {
      const uid = await prepareReservation({ topUp: 1_000, reservation: 600 });

      await settle(db, settlement(uid, { finishReason, deliveredText }));

      expect((await db.doc(`users/${uid}/ledger/req-1_refund`).get()).exists).toBe(false);
      expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 600 });
    },
  );

  it('falha sem reserva correspondente, sem gravar lançamento', async () => {
    const uid = testUid();

    await expect(settle(db, settlement(uid))).rejects.toThrow('Reserva não encontrada');
    expect((await db.collection(`users/${uid}/ledger`).get()).empty).toBe(true);
  });

  it.each([Number.NaN, -1, 1.5])('recusa custo inválido %s em vez de cobrar zero', async (cost) => {
    const uid = await prepareReservation({ topUp: 1_000, reservation: 600 });

    await expect(settle(db, settlement(uid, { costNanoUsd: cost }))).rejects.toThrow(RangeError);
    expect(await readWallet(db, uid)).toMatchObject({ heldMicropoints: 600 });
  });

  it('a soma dos lançamentos é igual ao saldo depois de vários acertos', async () => {
    const uid = testUid();
    await creditAllowance(db, { uid, periodId: '2026-12-02', allowanceNanoUsd: 700 });
    await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 2_000 });
    const costs = [250, 600, 90, 1_300];
    for (const [i, cost] of costs.entries()) {
      const requestId = `req-${String(i)}`;
      await reserve(db, { uid, requestId, worstCaseNanoUsd: 600, alternatives: [], now: NOW });
      await settle(db, {
        ...settlement(uid, { costNanoUsd: cost }),
        requestId,
        ...(i === 2 ? { finishReason: 'length', deliveredText: false } : {}),
      });
    }

    const wallet = await readWallet(db, uid);
    expect(wallet.heldMicropoints).toBe(0);
    expect(await ledgerSum(db, uid)).toBe(wallet.franchiseMicropoints + wallet.topupMicropoints);
    expect(wallet.franchiseMicropoints + wallet.topupMicropoints).toBe(
      700 + 2_000 - 250 - 600 - 1_300,
    );
  });
});

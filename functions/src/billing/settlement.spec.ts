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
    planId: 'free',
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

    expect(await readWallet(db, uid)).toMatchObject({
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

    expect(await readWallet(db, uid)).toMatchObject({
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

    expect(await readWallet(db, uid)).toMatchObject({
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

    expect(await readWallet(db, uid)).toMatchObject({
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

    expect(await readWallet(db, uid)).toMatchObject({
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

  it('estorna integralmente a imagem não entregue (#126), com qualquer finish_reason', async () => {
    const uid = await prepareReservation({ topUp: 1_000, reservation: 600 });

    await settle(db, settlement(uid, { costNanoUsd: 500, refund: true }));

    expect(await readWallet(db, uid)).toMatchObject({
      topupMicropoints: 1_000,
      heldMicropoints: 0,
    });
    expect((await db.doc(`users/${uid}/ledger/req-1_refund`).get()).data()).toMatchObject({
      type: 'refund',
      amountMicropoints: 500,
    });
    expect(await ledgerSum(db, uid)).toBe(1_000);
  });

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
      await reserve(db, {
        planId: 'free',
        uid,
        requestId,
        worstCaseNanoUsd: 600,
        alternatives: [],
        now: NOW,
      });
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

describe('settle com pacotes de franquia (#91)', () => {
  const ACCUMULATES = { validityMonths: 3, capMultiplier: 2 };
  const DEC = new Date('2026-12-05T15:00:00Z');
  const JAN = new Date('2027-01-05T15:00:00Z');

  async function lotsOf(uid: string) {
    const lots = (await db.doc(`wallets/${uid}`).get()).get('franchiseLots') as {
      id: string;
      micropoints: number;
    }[];
    return lots.map((l) => [l.id, l.micropoints]);
  }

  async function paidUser(): Promise<string> {
    const uid = testUid();
    await creditAllowance(db, {
      uid,
      periodId: '2026-12',
      allowanceNanoUsd: 1_000,
      accumulation: ACCUMULATES,
      now: DEC,
    });
    await creditAllowance(db, {
      uid,
      periodId: '2027-01',
      allowanceNanoUsd: 1_000,
      accumulation: ACCUMULATES,
      now: JAN,
    });
    return uid;
  }

  async function reserveAt(uid: string, worstCase: number, now: Date, requestId = 'req-1') {
    await reserve(db, {
      planId: 'free',
      uid,
      requestId,
      worstCaseNanoUsd: worstCase,
      alternatives: [],
      now,
    });
  }

  it('FIFO: consome primeiro o pacote que vence antes, depois o seguinte', async () => {
    const uid = await paidUser();
    await reserveAt(uid, 1_500, JAN);

    await settle(db, { ...settlement(uid, { costNanoUsd: 1_200 }), now: JAN });

    expect(await lotsOf(uid)).toEqual([
      ['2026-12', 0],
      ['2027-01', 800],
    ]);
    const usage = await db.doc(`users/${uid}/ledger/req-1_usage`).get();
    expect(usage.get('franchiseMicropoints')).toBe(-1_200);
    expect(await ledgerSum(db, uid)).toBe(800);
  });

  it('a recarga só é consumida depois de todos os pacotes', async () => {
    const uid = await paidUser();
    await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 500 });
    await reserveAt(uid, 2_400, JAN);

    await settle(db, { ...settlement(uid, { costNanoUsd: 2_300 }), now: JAN });

    expect(await lotsOf(uid)).toEqual([
      ['2026-12', 0],
      ['2027-01', 0],
    ]);
    expect(await readWallet(db, uid)).toMatchObject({
      franchiseMicropoints: 0,
      topupMicropoints: 200,
      heldMicropoints: 0,
    });
  });

  it('Free com pacotes remanescentes: franquia do dia, depois pacotes em FIFO, depois recarga', async () => {
    const uid = await paidUser();
    await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 500 });
    const freeDay = new Date('2027-01-20T15:00:00Z');
    await creditAllowance(db, {
      uid,
      periodId: '2027-01-20',
      allowanceNanoUsd: 30,
      accumulation: null,
      now: freeDay,
    });
    await reserveAt(uid, 1_200, freeDay);

    await settle(db, { ...settlement(uid, { costNanoUsd: 1_100 }), now: freeDay });

    expect(await lotsOf(uid)).toEqual([
      ['2026-12', 0],
      ['2027-01', 930],
      ['2027-01-20', 0],
    ]);
    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 500 });
  });

  describe('reserva aberta sobre pacote que vence (regra a)', () => {
    async function reservedBeforeExpiry(): Promise<string> {
      const uid = testUid();
      await creditAllowance(db, {
        uid,
        periodId: '2026-12',
        allowanceNanoUsd: 1_000,
        accumulation: ACCUMULATES,
        now: DEC,
      });
      await reserveAt(uid, 600, new Date('2027-03-05T14:59:00Z'));
      return uid;
    }

    const AFTER = new Date('2027-03-05T15:10:00Z');

    it('a expiração durante a chamada só dá baixa no que não está reservado', async () => {
      const uid = await reservedBeforeExpiry();

      await creditAllowance(db, {
        uid,
        periodId: '2027-03',
        allowanceNanoUsd: 1_000,
        accumulation: ACCUMULATES,
        now: AFTER,
      });

      const writeOff = await db.doc(`users/${uid}/ledger/expiration-2026-12-1_expiration`).get();
      expect(writeOff.get('amountMicropoints')).toBe(-400);
      expect(await lotsOf(uid)).toEqual([
        ['2026-12', 600],
        ['2027-03', 1_000],
      ]);
    });

    it('o acerto debita do pacote vencido e dá baixa na sobra, sem saldo negativo', async () => {
      const uid = await reservedBeforeExpiry();
      await creditAllowance(db, {
        uid,
        periodId: '2027-03',
        allowanceNanoUsd: 1_000,
        accumulation: ACCUMULATES,
        now: AFTER,
      });

      await settle(db, { ...settlement(uid, { costNanoUsd: 450 }), now: AFTER });

      expect(await lotsOf(uid)).toEqual([['2027-03', 1_000]]);
      const second = await db.doc(`users/${uid}/ledger/expiration-2026-12-2_expiration`).get();
      expect(second.get('amountMicropoints')).toBe(-150);
      expect(await readWallet(db, uid)).toMatchObject({
        franchiseMicropoints: 1_000,
        heldMicropoints: 0,
      });
      expect(await ledgerSum(db, uid)).toBe(1_000);
    });

    it('acerto depois do vencimento sem passe anterior: honra a reserva e dá baixa no resto', async () => {
      const uid = await reservedBeforeExpiry();

      await settle(db, { ...settlement(uid, { costNanoUsd: 450 }), now: AFTER });

      expect(await lotsOf(uid)).toEqual([]);
      const usage = await db.doc(`users/${uid}/ledger/req-1_usage`).get();
      expect(usage.get('franchiseMicropoints')).toBe(-450);
      const writeOff = await db.doc(`users/${uid}/ledger/expiration-2026-12-1_expiration`).get();
      expect(writeOff.get('amountMicropoints')).toBe(-550);
      expect(await readWallet(db, uid)).toMatchObject({
        franchiseMicropoints: 0,
        heldMicropoints: 0,
      });
      expect(await ledgerSum(db, uid)).toBe(0);
    });

    it('é idempotente: repetir o acerto e o passe não lança nada de novo', async () => {
      const uid = await reservedBeforeExpiry();
      const input = { ...settlement(uid, { costNanoUsd: 450 }), now: AFTER };
      await settle(db, input);

      await settle(db, input);
      await creditAllowance(db, {
        uid,
        periodId: '2027-03',
        allowanceNanoUsd: 1_000,
        accumulation: ACCUMULATES,
        now: AFTER,
      });

      const ledger = await db.collection(`users/${uid}/ledger`).get();
      expect(ledger.docs.map((d) => d.id).sort()).toEqual([
        'allowance-2026-12_allowance',
        'allowance-2027-03_allowance',
        'expiration-2026-12-1_expiration',
        'req-1_usage',
      ]);
      expect(await ledgerSum(db, uid)).toBe(1_000);
    });

    it('expiração e acerto concorrentes terminam consistentes', async () => {
      const uid = await reservedBeforeExpiry();

      await Promise.all([
        settle(db, { ...settlement(uid, { costNanoUsd: 450 }), now: AFTER }),
        creditAllowance(db, {
          uid,
          periodId: '2027-03',
          allowanceNanoUsd: 1_000,
          accumulation: ACCUMULATES,
          now: AFTER,
        }),
      ]);

      expect(await lotsOf(uid)).toEqual([['2027-03', 1_000]]);
      expect(await readWallet(db, uid)).toMatchObject({
        franchiseMicropoints: 1_000,
        heldMicropoints: 0,
      });
      // Consumo de 450 e baixa total de 550 do pacote vencido, em uma ou duas baixas.
      expect(await ledgerSum(db, uid)).toBe(1_000);
      const ledger = await db.collection(`users/${uid}/ledger`).get();
      const writeOffs = ledger.docs
        .filter((d) => d.get('type') === 'expiration')
        .reduce((sum, d) => sum + (d.get('amountMicropoints') as number), 0);
      expect(writeOffs).toBe(-550);
    });
  });
});

/** Conta Free no nível 1 do limite diário (#132): só o saldo pago conta. */
describe('reserva só com o saldo pago', () => {
  const reservePaidOnly = (uid: string, worstCaseNanoUsd: number) =>
    reserve(db, {
      uid,
      requestId: 'req-1',
      worstCaseNanoUsd,
      paidOnly: true,
      planId: 'free',
      alternatives: [],
      now: NOW,
    });

  async function freeWallet({ topUp = 0, monthly = 0 }: { topUp?: number; monthly?: number }) {
    const uid = testUid();
    if (monthly > 0) {
      await creditAllowance(db, {
        uid,
        periodId: '2026-11',
        allowanceNanoUsd: monthly,
        accumulation: { validityMonths: 3, capMultiplier: 2 },
        now: new Date('2026-11-10T12:00:00Z'),
      });
    }
    await creditAllowance(db, {
      uid,
      periodId: '2026-12-02',
      allowanceNanoUsd: 1_000,
      now: NOW,
    });
    if (topUp > 0) await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: topUp });
    return uid;
  }

  const lotsOf = async (uid: string) =>
    Object.fromEntries(
      ((await readWallet(db, uid)).franchiseLots ?? []).map((lot) => [lot.id, lot.micropoints]),
    );

  it('debita a recarga e deixa a franquia do dia intacta', async () => {
    const uid = await freeWallet({ topUp: 1_000 });
    await reservePaidOnly(uid, 600);
    await settle(db, settlement(uid, { now: NOW }));

    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 600, heldMicropoints: 0 });
    expect(await lotsOf(uid)).toEqual({ '2026-12-02': 1_000 });
    expect((await db.doc(`users/${uid}/ledger/req-1_usage`).get()).data()).toMatchObject({
      franchiseMicropoints: 0,
      topupMicropoints: -400,
    });
  });

  it('gasta o pacote que sobrou do plano pago antes da recarga, nunca a franquia do dia', async () => {
    const uid = await freeWallet({ topUp: 1_000, monthly: 300 });
    await reservePaidOnly(uid, 600);
    await settle(db, settlement(uid, { now: NOW }));

    expect(await lotsOf(uid)).toEqual({ '2026-11': 0, '2026-12-02': 1_000 });
    expect((await readWallet(db, uid)).topupMicropoints).toBe(900);
  });

  it('a franquia do dia não cobre a reserva: 402 sem bloquear nada', async () => {
    const uid = await freeWallet({ topUp: 500 });
    await expect(reservePaidOnly(uid, 600)).rejects.toMatchObject({
      status: 402,
      code: 'INSUFFICIENT_BALANCE',
    });
    expect((await readWallet(db, uid)).heldMicropoints).toBe(0);
  });

  it('o reservado por outra mensagem não conta como saldo pago livre', async () => {
    const uid = await freeWallet({ topUp: 1_000 });
    await reserve(db, {
      uid,
      requestId: 'outra',
      worstCaseNanoUsd: 500,
      paidOnly: true,
      planId: 'free',
      alternatives: [],
      now: NOW,
    });
    await expect(reservePaidOnly(uid, 600)).rejects.toMatchObject({ status: 402 });
  });

  it('custo acima da reserva e do saldo pago vira déficit, sem tocar a franquia do dia', async () => {
    const uid = await freeWallet({ topUp: 600 });
    await reservePaidOnly(uid, 600);
    await settle(db, settlement(uid, { costNanoUsd: 700, now: NOW }));

    const wallet = await readWallet(db, uid);
    expect(wallet.topupMicropoints).toBe(0);
    expect(await lotsOf(uid)).toEqual({ '2026-12-02': 1_000, legacy: -100 });
    expect(await ledgerSum(db, uid)).toBe(wallet.franchiseMicropoints + wallet.topupMicropoints);
  });

  it('estorno integral devolve tudo ao saldo pago', async () => {
    const uid = await freeWallet({ topUp: 1_000 });
    await reservePaidOnly(uid, 600);
    await settle(db, settlement(uid, { refund: true, now: NOW }));
    expect((await readWallet(db, uid)).topupMicropoints).toBe(1_000);
    expect(await lotsOf(uid)).toEqual({ '2026-12-02': 1_000 });
  });
});

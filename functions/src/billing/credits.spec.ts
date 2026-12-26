import { testDb, seedConversionRate, ledgerSum, testUid } from '../testing/firestore';
import { HttpError } from '../errors';
import { Timestamp } from 'firebase-admin/firestore';
import { creditAllowance, creditStripeTopUp, creditTopUp, readWallet } from './credits';
import { reserve } from './reservation';
import { settle } from './settlement';

const db = testDb();
const RATE = 2857;

beforeEach(async () => {
  await seedConversionRate(db, 'test-rate', RATE);
});

describe('readWallet', () => {
  it('devolve saldo zerado para quem ainda não tem lançamentos', async () => {
    expect(await readWallet(db, testUid())).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 0,
      heldMicropoints: 0,
    });
  });
});

describe('creditAllowance', () => {
  it('cria o lançamento franquia convertido pelo fator vigente e credita a carteira', async () => {
    const uid = testUid();

    // US$ 0,01 × 2857 pontos/USD = 28,57 pontos
    await creditAllowance(db, { uid, periodId: '2026-12-02', allowanceNanoUsd: 10_000_000 });

    const entry = await db.doc(`users/${uid}/ledger/allowance-2026-12-02_allowance`).get();
    expect(entry.data()).toMatchObject({
      uid,
      type: 'allowance',
      requestId: 'allowance-2026-12-02',
      amountMicropoints: 28_570_000,
      franchiseMicropoints: 28_570_000,
      topupMicropoints: 0,
      costNanoUsd: null,
      conversionRateId: 'test-rate',
      pointsPerUsd: RATE,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    expect(entry.get('createdAt')).toBeDefined();
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
  });

  it('é idempotente por período: repetir não credita de novo', async () => {
    const uid = testUid();
    const input = { uid, periodId: '2026-12-02', allowanceNanoUsd: 10_000_000 };

    await creditAllowance(db, input);
    await creditAllowance(db, input);

    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
    expect(await ledgerSum(db, uid)).toBe(28_570_000);
  });

  it('falha fechado (503) quando não há fator vigente configurado', async () => {
    await db.doc('config/billing').delete();

    await expect(
      creditAllowance(db, { uid: testUid(), periodId: '2026-12-02', allowanceNanoUsd: 1 }),
    ).rejects.toMatchObject({ status: 503, code: 'CONVERSION_RATE_UNAVAILABLE' });
    await expect(
      creditAllowance(db, { uid: testUid(), periodId: '2026-12-02', allowanceNanoUsd: 1 }),
    ).rejects.toBeInstanceOf(HttpError);
  });
});

describe('creditTopUp', () => {
  it('credita a recarga no saldo de recarga, idempotente pelo id do evento', async () => {
    const uid = testUid();

    await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 5_000_000 });
    await creditTopUp(db, { uid, eventId: 'evt-1', micropoints: 5_000_000 });

    const entry = await db.doc(`users/${uid}/ledger/evt-1_top_up`).get();
    expect(entry.data()).toMatchObject({
      type: 'top_up',
      amountMicropoints: 5_000_000,
      franchiseMicropoints: 0,
      topupMicropoints: 5_000_000,
      conversionRateId: 'test-rate',
    });
    expect(await readWallet(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 5_000_000,
      heldMicropoints: 0,
    });
  });
});

describe('rastreio do gateway (#10)', () => {
  it('a franquia paga guarda a fatura e o evento da Stripe que a concederam', async () => {
    const uid = testUid();
    await creditAllowance(db, {
      uid,
      periodId: 'sub_1-2027-01-05',
      allowanceNanoUsd: 10_000_000,
      accumulation: { validityMonths: 3, capMultiplier: 2 },
      reference: { gatewayEventId: 'evt_1', gatewayObjectId: 'in_1' },
    });
    const entry = await db.doc(`users/${uid}/ledger/allowance-sub_1-2027-01-05_allowance`).get();
    expect(entry.data()).toMatchObject({
      source: 'plan',
      gatewayEventId: 'evt_1',
      gatewayObjectId: 'in_1',
    });
  });

  it('a recarga guarda a origem e a referência do pagamento', async () => {
    const uid = testUid();
    await creditTopUp(db, {
      uid,
      eventId: 'topup-cs_1',
      micropoints: 1_000_000,
      source: 'stripe',
      reference: { gatewayEventId: 'evt_2', gatewayObjectId: 'cs_1' },
    });
    const entry = await db.doc(`users/${uid}/ledger/topup-cs_1_top_up`).get();
    expect(entry.data()).toMatchObject({
      source: 'stripe',
      gatewayEventId: 'evt_2',
      gatewayObjectId: 'cs_1',
    });
  });

  it('a recarga sem referência não grava campos do gateway', async () => {
    const uid = testUid();
    await creditTopUp(db, { uid, eventId: 'evt-x', micropoints: 1_000_000 });
    const entry = (await db.doc(`users/${uid}/ledger/evt-x_top_up`).get()).data();
    expect(entry).not.toHaveProperty('gatewayEventId');
    expect(entry).not.toHaveProperty('source');
  });
});

describe('creditAllowance com pacotes (#91)', () => {
  const MONTHLY = 5_000_000_000; // 5.000 pontos com fator 1000 (1 nUSD = 1 µponto)
  const ACCUMULATES = { validityMonths: 3, capMultiplier: 2 };
  const DEC = new Date('2026-12-05T15:00:00Z');
  const JAN = new Date('2027-01-05T15:00:00Z');
  const FEB = new Date('2027-02-05T15:00:00Z');

  beforeEach(async () => {
    await seedConversionRate(db, 'rate-1000', 1000);
  });

  function paid(uid: string, periodId: string, now: Date, allowanceNanoUsd = MONTHLY) {
    return creditAllowance(db, { uid, periodId, allowanceNanoUsd, accumulation: ACCUMULATES, now });
  }

  async function lotsOf(uid: string) {
    return (await db.doc(`wallets/${uid}`).get()).get('franchiseLots') as {
      id: string;
      kind: string;
      micropoints: number;
      expiresAt: Timestamp | null;
      writeOffs: number;
    }[];
  }

  it('cria o pacote do mês com validade de 3 meses a partir da concessão', async () => {
    const uid = testUid();

    await paid(uid, '2026-12', DEC);

    expect(await lotsOf(uid)).toEqual([
      {
        id: '2026-12',
        kind: 'monthly',
        micropoints: MONTHLY,
        expiresAt: Timestamp.fromDate(new Date('2027-03-05T15:00:00Z')),
        writeOffs: 0,
      },
    ]);
    const entry = await db.doc(`users/${uid}/ledger/allowance-2026-12_allowance`).get();
    expect(entry.data()).toMatchObject({
      type: 'allowance',
      source: 'plan',
      amountMicropoints: MONTHLY,
      franchiseMicropoints: MONTHLY,
      lotId: '2026-12',
      lotExpiresAt: Timestamp.fromDate(new Date('2027-03-05T15:00:00Z')),
    });
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: MONTHLY });
  });

  it('acumula: a sobra do mês não zera na virada', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);

    await paid(uid, '2027-01', JAN);

    expect((await lotsOf(uid)).map((l) => [l.id, l.micropoints])).toEqual([
      ['2026-12', MONTHLY],
      ['2027-01', MONTHLY],
    ]);
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 2 * MONTHLY });
    expect(await ledgerSum(db, uid)).toBe(2 * MONTHLY);
  });

  it('teto 2×: o pacote novo só preenche o espaço até 2× a franquia mensal', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);
    await paid(uid, '2027-01', JAN);
    await db.doc(`wallets/${uid}`).update({
      franchiseMicropoints: 2 * MONTHLY - 1_000,
      franchiseLots: (await lotsOf(uid)).map((l, i) =>
        i === 0 ? { ...l, micropoints: MONTHLY - 1_000 } : l,
      ),
    });

    await paid(uid, '2027-02', FEB);

    const entry = await db.doc(`users/${uid}/ledger/allowance-2027-02_allowance`).get();
    expect(entry.get('amountMicropoints')).toBe(1_000);
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 2 * MONTHLY });
  });

  it('teto 2× atingido: grava o lançamento do período zerado, sem pacote e sem cortar o saldo', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);
    await paid(uid, '2027-01', JAN);

    await paid(uid, '2027-02', FEB);

    const entry = await db.doc(`users/${uid}/ledger/allowance-2027-02_allowance`).get();
    expect(entry.data()).toMatchObject({
      type: 'allowance',
      source: 'plan',
      amountMicropoints: 0,
      franchiseMicropoints: 0,
      topupMicropoints: 0,
    });
    expect(entry.get('lotId')).toBeUndefined();
    expect((await lotsOf(uid)).map((l) => l.id)).toEqual(['2026-12', '2027-01']);
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 2 * MONTHLY });
    expect(await ledgerSum(db, uid)).toBe(2 * MONTHLY);
  });

  it('no teto em 01/02, gastar em 02/02 não libera crédito tardio do mesmo período', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);
    await paid(uid, '2027-01', JAN);
    await paid(uid, '2027-02', new Date('2027-02-01T15:00:00Z'));
    const spentAt = new Date('2027-02-02T15:00:00Z');
    await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'gasto',
      worstCaseNanoUsd: 5_000,
      alternatives: [],
      now: spentAt,
    });
    await settle(db, {
      uid,
      requestId: 'gasto',
      costNanoUsd: 5_000,
      model: 'm',
      tokensIn: 1,
      tokensOut: 1,
      finishReason: 'stop',
      deliveredText: true,
      now: spentAt,
    });

    await paid(uid, '2027-02', new Date('2027-02-02T16:00:00Z'));

    expect(await readWallet(db, uid)).toMatchObject({
      franchiseMicropoints: 2 * MONTHLY - 5_000,
    });
    expect(await ledgerSum(db, uid)).toBe(2 * MONTHLY - 5_000);
  });

  it('downgrade de Pro para Plus no meio do mês não concede de novo o período já fechado pelo teto', async () => {
    const uid = testUid();
    const PRO = 3 * MONTHLY;
    await paid(uid, '2026-12', DEC, PRO);
    await paid(uid, '2027-01', JAN, PRO);
    // Pro no teto em fevereiro: o período fecha com lançamento zerado.
    await paid(uid, '2027-02', new Date('2027-02-01T15:00:00Z'), PRO);
    // Gasta até ficar abaixo do teto do Plus (2× 5.000 pontos).
    await db.doc(`wallets/${uid}`).update({
      franchiseMicropoints: MONTHLY,
      franchiseLots: (await lotsOf(uid)).map((l, i) => ({
        ...l,
        micropoints: i === 0 ? MONTHLY : 0,
      })),
    });

    await paid(uid, '2027-02', new Date('2027-02-15T15:00:00Z'), MONTHLY);

    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: MONTHLY });
  });

  it('expira o pacote aos 3 meses com baixa rastreável e idempotente no ledger', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);
    await paid(uid, '2027-01', JAN);
    const atExpiry = new Date('2027-03-05T15:00:00Z');

    await paid(uid, '2027-03', atExpiry);
    await paid(uid, '2027-03', atExpiry);

    const writeOff = await db.doc(`users/${uid}/ledger/expiration-2026-12-1_expiration`).get();
    expect(writeOff.data()).toMatchObject({
      uid,
      type: 'expiration',
      requestId: 'expiration-2026-12-1',
      lotId: '2026-12',
      amountMicropoints: -MONTHLY,
      franchiseMicropoints: -MONTHLY,
      topupMicropoints: 0,
      costNanoUsd: null,
      conversionRateId: null,
      pointsPerUsd: null,
    });
    expect((await lotsOf(uid)).map((l) => l.id)).toEqual(['2027-01', '2027-03']);
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 2 * MONTHLY });
    expect(await ledgerSum(db, uid)).toBe(2 * MONTHLY);
  });

  it('não vence um instante antes dos 3 meses', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);

    await paid(uid, '2027-03', new Date('2027-03-05T14:59:59Z'));

    expect((await lotsOf(uid)).map((l) => l.id)).toEqual(['2026-12', '2027-03']);
  });

  it('expira mesmo quando o pacote do período já foi concedido', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);
    await paid(uid, '2027-03', new Date('2027-03-01T15:00:00Z'));

    await paid(uid, '2027-03', new Date('2027-03-06T15:00:00Z'));

    expect((await lotsOf(uid)).map((l) => l.id)).toEqual(['2027-03']);
  });

  it('expiração com reserva aberta: retém no pacote vencido só o que está bloqueado', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);
    await db.doc(`wallets/${uid}`).update({ heldMicropoints: 300 });

    await paid(uid, '2027-03', new Date('2027-03-06T15:00:00Z'));

    const writeOff = await db.doc(`users/${uid}/ledger/expiration-2026-12-1_expiration`).get();
    expect(writeOff.get('amountMicropoints')).toBe(-(MONTHLY - 300));
    expect((await lotsOf(uid)).map((l) => [l.id, l.micropoints, l.writeOffs])).toEqual([
      ['2026-12', 300, 1],
      ['2027-03', MONTHLY, 0],
    ]);
    expect(await ledgerSum(db, uid)).toBe(MONTHLY + 300);
  });

  it('troca de plano: o teto usa a franquia do plano novo e não corta o saldo', async () => {
    const uid = testUid();
    // Pro (3× a franquia do Plus) até dezembro; Plus a partir de janeiro.
    await paid(uid, '2026-12', DEC, 3 * MONTHLY);

    await paid(uid, '2027-01', JAN, MONTHLY);

    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 3 * MONTHLY });
    const entry = await db.doc(`users/${uid}/ledger/allowance-2027-01_allowance`).get();
    expect(entry.get('amountMicropoints')).toBe(0);
  });

  it('downgrade para o Free: os pacotes mantêm a validade e a franquia do dia entra inteira', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);

    await creditAllowance(db, {
      uid,
      periodId: '2027-01-05',
      allowanceNanoUsd: 30_000_000,
      accumulation: null,
      now: JAN,
    });

    expect((await lotsOf(uid)).map((l) => [l.id, l.kind, l.micropoints, l.expiresAt])).toEqual([
      ['2026-12', 'monthly', MONTHLY, Timestamp.fromDate(new Date('2027-03-05T15:00:00Z'))],
      ['2027-01-05', 'daily', 30_000_000, Timestamp.fromDate(new Date('2027-01-06T03:00:00Z'))],
    ]);
  });

  it('Free sem acúmulo: a sobra do dia vence no fim do dia e o dia seguinte começa cheio', async () => {
    const uid = testUid();
    const free = (periodId: string, now: Date) =>
      creditAllowance(db, { uid, periodId, allowanceNanoUsd: 30_000_000, accumulation: null, now });
    await free('2026-12-04', new Date('2026-12-04T12:00:00Z'));

    await free('2026-12-05', new Date('2026-12-05T12:00:00Z'));

    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 30_000_000 });
    const writeOff = await db.doc(`users/${uid}/ledger/expiration-2026-12-04-1_expiration`).get();
    expect(writeOff.get('amountMicropoints')).toBe(-30_000_000);
    expect(await ledgerSum(db, uid)).toBe(30_000_000);
  });

  it('perdoa o saldo de franquia negativo ao conceder o pacote novo', async () => {
    const uid = testUid();
    await paid(uid, '2026-12', DEC);
    await db.doc(`wallets/${uid}`).update({
      franchiseMicropoints: -1_000,
      // Estado do déficit (addDeficit): pacote datado zerado e o legacy negativo.
      franchiseLots: [
        ...(await lotsOf(uid)).map((l) => ({ ...l, micropoints: 0 })),
        { id: 'legacy', kind: 'legacy', micropoints: -1_000, expiresAt: null, writeOffs: 0 },
      ],
    });

    await paid(uid, '2027-01', JAN);

    const entry = await db.doc(`users/${uid}/ledger/allowance-2027-01_allowance`).get();
    expect(entry.get('amountMicropoints')).toBe(MONTHLY + 1_000);
    expect(entry.get('franchiseMicropoints')).toBe(MONTHLY + 1_000);
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: MONTHLY });
  });

  describe('carteira anterior à #91 (saldo sem pacotes)', () => {
    it('Free no dia seguinte: a sobra de ontem vence e o dia começa cheio', async () => {
      const uid = testUid();
      await db.doc(`wallets/${uid}`).set({
        franchiseMicropoints: 7_000_000,
        topupMicropoints: 0,
        heldMicropoints: 0,
      });

      await creditAllowance(db, {
        uid,
        periodId: '2026-12-05',
        allowanceNanoUsd: 30_000_000,
        accumulation: null,
        now: new Date('2026-12-05T12:00:00Z'),
      });

      expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 30_000_000 });
      const writeOff = await db.doc(`users/${uid}/ledger/expiration-legacy-1_expiration`).get();
      expect(writeOff.get('amountMicropoints')).toBe(-7_000_000);
    });

    it('Free no mesmo dia da concessão: o saldo vira o pacote do dia', async () => {
      const uid = testUid();
      const input = {
        uid,
        periodId: '2026-12-05',
        allowanceNanoUsd: 30_000_000,
        accumulation: null,
        now: new Date('2026-12-05T12:00:00Z'),
      };
      await creditAllowance(db, input);
      await db.doc(`wallets/${uid}`).set({
        franchiseMicropoints: 7_000_000,
        topupMicropoints: 0,
        heldMicropoints: 0,
      });

      await creditAllowance(db, input);

      expect(await lotsOf(uid)).toEqual([
        {
          id: 'legacy',
          kind: 'daily',
          micropoints: 7_000_000,
          expiresAt: Timestamp.fromDate(new Date('2026-12-06T03:00:00Z')),
          writeOffs: 0,
        },
      ]);
    });

    it('plano pago: o saldo ganha a validade de um pacote concedido agora', async () => {
      const uid = testUid();
      await db.doc(`wallets/${uid}`).set({
        franchiseMicropoints: 7_000_000,
        topupMicropoints: 0,
        heldMicropoints: 0,
      });

      await paid(uid, '2026-12', DEC);

      expect((await lotsOf(uid)).map((l) => [l.id, l.kind, l.micropoints, l.expiresAt])).toEqual([
        ['legacy', 'monthly', 7_000_000, Timestamp.fromDate(new Date('2027-03-05T15:00:00Z'))],
        ['2026-12', 'monthly', MONTHLY, Timestamp.fromDate(new Date('2027-03-05T15:00:00Z'))],
      ]);
    });
  });
});

describe('creditStripeTopUp (#10)', () => {
  const REF = { gatewayEventId: 'evt_t', gatewayObjectId: 'cs_t' };

  it('converte o valor pago pelo pointsPerBrl da versão do checkout e lança a recarga rastreável, uma vez', async () => {
    const uid = testUid();
    await db.doc('conversionRates/brl-v1').set({ pointsPerUsd: RATE, pointsPerBrl: 40 });
    const input = {
      uid,
      sessionId: 'cs_t',
      amountBrlCents: 2550,
      conversionRateId: 'brl-v1',
      reference: REF,
    };

    await creditStripeTopUp(db, input);
    await creditStripeTopUp(db, input);

    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 1_020_000_000 });
    expect(await ledgerSum(db, uid)).toBe(1_020_000_000);
    const entry = await db.doc(`users/${uid}/ledger/topup-cs_t_top_up`).get();
    expect(entry.data()).toMatchObject({
      type: 'top_up',
      source: 'stripe',
      amountMicropoints: 1_020_000_000,
      topupMicropoints: 1_020_000_000,
      amountBrlCents: 2550,
      conversionRateId: 'brl-v1',
      pointsPerUsd: RATE,
      pointsPerBrl: 40,
      gatewayEventId: 'evt_t',
      gatewayObjectId: 'cs_t',
    });
  });

  it.each([
    ['sem o documento', null],
    ['sem pointsPerBrl', { pointsPerUsd: RATE }],
    ['com pointsPerBrl fracionário', { pointsPerUsd: RATE, pointsPerBrl: 2.5 }],
  ])('%s, falha fechado (503 TOP_UP_RATE_UNAVAILABLE) sem lançar nada', async (_, rate) => {
    const uid = testUid();
    const id = `brl-${uid}`;
    if (rate) await db.doc(`conversionRates/${id}`).set(rate);

    const credit = creditStripeTopUp(db, {
      uid,
      sessionId: 'cs_x',
      amountBrlCents: 1000,
      conversionRateId: id,
      reference: REF,
    });

    await expect(credit).rejects.toMatchObject({ status: 503, code: 'TOP_UP_RATE_UNAVAILABLE' });
    expect(await ledgerSum(db, uid)).toBe(0);
  });
});

describe('recarga tira a marca da cota do Free (bloco 2, #10)', () => {
  async function walletInFreeQuota(uid: string) {
    await db.doc(`wallets/${uid}`).set({
      franchiseMicropoints: 0,
      topupMicropoints: 0,
      heldMicropoints: 0,
      freeQuotaMicropoints: 100,
      freeQuotaPeriodId: '2027-01-10',
    });
  }

  it('creditTopUp remove o freeQuotaPeriodId e mantém o saldo da cota', async () => {
    const uid = testUid();
    await walletInFreeQuota(uid);

    await creditTopUp(db, { uid, eventId: 'evt-q', micropoints: 1_000_000 });

    const wallet = await readWallet(db, uid);
    expect(wallet.freeQuotaPeriodId).toBeUndefined();
    expect(wallet.freeQuotaMicropoints).toBe(100);
  });

  it('creditStripeTopUp remove o freeQuotaPeriodId', async () => {
    const uid = testUid();
    await walletInFreeQuota(uid);
    await db.doc('conversionRates/brl-q').set({ pointsPerUsd: RATE, pointsPerBrl: 40 });

    await creditStripeTopUp(db, {
      uid,
      sessionId: 'cs_q',
      amountBrlCents: 1000,
      conversionRateId: 'brl-q',
      reference: { gatewayEventId: 'evt_q', gatewayObjectId: 'cs_q' },
    });

    expect((await readWallet(db, uid)).freeQuotaPeriodId).toBeUndefined();
  });
});

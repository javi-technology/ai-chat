import { logger } from 'firebase-functions';
import { creditTopUp } from '../billing/credits';
import {
  markPendingCost,
  reconcileReservations,
  releaseReservation,
} from '../billing/reconciliation';
import { reserve } from '../billing/reservation';
import { settle } from '../billing/settlement';
import { clearReservations, seedConversionRate, testDb, testUid } from '../testing/firestore';
import { clearSpend, spendOf } from '../testing/spend';

/** O que entra no contador global a partir da reserva do usuário. */
const db = testDb();
const NOW = new Date('2031-04-10T18:00:00Z');
const DAY = '2031-04-10';
const NEXT = new Date('2031-04-11T07:00:00Z');
const NEXT_DAY = '2031-04-11';

beforeEach(async () => {
  vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
  await clearReservations(db);
  await Promise.all([clearSpend(db, DAY), clearSpend(db, NEXT_DAY)]);
  await seedConversionRate(db, 'rate-1000', 1000);
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function open() {
  const key = { uid: testUid(), requestId: 'req-1' };
  await creditTopUp(db, { uid: key.uid, eventId: 'evt-1', micropoints: 5_000 });
  await reserve(db, {
    ...key,
    planId: 'free',
    worstCaseNanoUsd: 600,
    absorbedNanoUsd: 50,
    alternatives: [],
    now: NOW,
  });
  return key;
}

const usage = {
  costNanoUsd: 200,
  model: 'm',
  tokensIn: 1,
  tokensOut: 1,
  finishReason: 'stop',
  deliveredText: true,
};

const reconcile = (costNanoUsd: number | null) =>
  reconcileReservations(db, {
    now: NEXT,
    maxAttempts: 10,
    lookup: () =>
      Promise.resolve(
        costNanoUsd === null
          ? { kind: 'no_data' as const }
          : {
              kind: 'cost' as const,
              costNanoUsd,
              model: 'm',
              tokensIn: 1,
              tokensOut: 1,
              finishReason: 'stop',
            },
      ),
  });

describe('contador global no acerto', () => {
  it('a reserva sozinha não conta', async () => {
    await open();
    expect(await spendOf(db, DAY)).toBe(0);
  });

  it('soma o custo real inteiro, com a parte absorvida, uma vez só', async () => {
    const key = await open();
    await settle(db, { ...key, ...usage, now: NOW });
    await settle(db, { ...key, ...usage, now: NOW });
    expect(await spendOf(db, DAY)).toBe(200);
  });

  it('conta o consumo estornado: a OpenRouter cobrou do mesmo jeito', async () => {
    const key = await open();
    await settle(db, { ...key, ...usage, refund: true, now: NOW });
    expect(await spendOf(db, DAY)).toBe(200);
  });

  it('acerto depois da meia-noite conta no dia em que a mensagem começou', async () => {
    const key = await open();
    await settle(db, { ...key, ...usage, now: NEXT });
    expect(await spendOf(db, DAY)).toBe(200);
    expect(await spendOf(db, NEXT_DAY)).toBe(0);
  });

  it('mensagem interrompida entra pelo pior caso, com a parte absorvida, uma vez só', async () => {
    const key = await open();
    await markPendingCost(db, { ...key, generationId: 'gen-1', deliveredText: false });
    await markPendingCost(db, { ...key, generationId: 'gen-1', deliveredText: false });
    expect(await spendOf(db, DAY)).toBe(650);
  });

  it('a reconciliação troca o pior caso pelo custo real no dia da mensagem', async () => {
    const key = await open();
    await markPendingCost(db, { ...key, generationId: 'gen-1', deliveredText: false });
    await reconcile(120);
    expect(await spendOf(db, DAY)).toBe(120);
    expect(await spendOf(db, NEXT_DAY)).toBe(0);
  });

  it('sem custo na reconciliação, o pior caso continua contado', async () => {
    const key = await open();
    await markPendingCost(db, { ...key, generationId: 'gen-1', deliveredText: false });
    await reconcile(null);
    expect(await spendOf(db, DAY)).toBe(650);
  });

  it('reserva liberada sem gerar não conta; pendente liberada devolve o pior caso', async () => {
    const released = await open();
    await releaseReservation(db, { ...released, now: NOW });
    expect(await spendOf(db, DAY)).toBe(0);

    const pending = await open();
    await markPendingCost(db, { ...pending, generationId: 'gen-1', deliveredText: false });
    await releaseReservation(db, { ...pending, now: NOW });
    expect(await spendOf(db, DAY)).toBe(0);
  });

  it('liberação com custo desconhecido conta o pior caso', async () => {
    const key = await open();
    await releaseReservation(db, { ...key, unknownCost: true, now: NOW });
    expect(await spendOf(db, DAY)).toBe(650);
  });
});

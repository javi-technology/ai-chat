import { readPlan } from '../catalog/catalog';
import { readWallet } from '../billing/credits';
import { seedConversionRate, testDb, testUid } from '../testing/firestore';
import { TEST_PLAN } from '../testing/chat';
import { ensureAllowance } from './allowance';

const db = testDb();

beforeEach(async () => {
  await seedConversionRate(db, 'rate-allowance', 1000);
  // O modelo não importa aqui: o plano só precisa ser válido (#92).
  const plan = { ...TEST_PLAN, models: { gpt: 'm-allowance' } };
  await db.doc('plans/free').set(plan);
  await db.doc('plans/plus').set(plan);
});

async function lotsOf(uid: string) {
  const lots = (await db.doc(`wallets/${uid}`).get()).get('franchiseLots') as {
    id: string;
    kind: string;
    micropoints: number;
    expiresAt: { toDate(): Date };
  }[];
  return lots.map((l) => [l.id, l.kind, l.micropoints, l.expiresAt.toDate().toISOString()]);
}

describe('ensureAllowance (#91)', () => {
  it('plano pago: pacote mensal de 3 meses a partir do instante da concessão, acumulando', async () => {
    const uid = testUid();
    const plan = await readPlan(db, 'plus');

    await ensureAllowance(db, uid, 'plus', plan, new Date('2026-12-05T15:00:00Z'));
    await ensureAllowance(db, uid, 'plus', plan, new Date('2027-01-07T15:00:00Z'));

    expect(await lotsOf(uid)).toEqual([
      ['2026-12', 'monthly', 1_000_000, '2027-03-05T15:00:00.000Z'],
      ['2027-01', 'monthly', 1_000_000, '2027-04-07T15:00:00.000Z'],
    ]);
  });

  it('Free: franquia do dia que vence à meia-noite de São Paulo daquele dia', async () => {
    const uid = testUid();
    const plan = await readPlan(db, 'free');

    await ensureAllowance(db, uid, 'free', plan, new Date('2026-12-03T12:00:00Z'));
    await ensureAllowance(db, uid, 'free', plan, new Date('2026-12-04T12:00:00Z'));

    expect(await lotsOf(uid)).toEqual([
      ['2026-12-04', 'daily', 1_000_000, '2026-12-05T03:00:00.000Z'],
    ]);
    expect(await readWallet(db, uid)).toMatchObject({ franchiseMicropoints: 1_000_000 });
  });

  it('plano pago pela Stripe não recebe pacote por mês civil: vem do ciclo pago (#10)', async () => {
    const uid = testUid();
    const plan = await readPlan(db, 'plus');

    await ensureAllowance(db, uid, 'plus', plan, new Date('2026-12-05T15:00:00Z'), 'stripe');

    expect((await db.doc(`wallets/${uid}`).get()).exists).toBe(false);
  });

  it('plano pago por concessão manual segue o mês civil (#10)', async () => {
    const uid = testUid();
    const plan = await readPlan(db, 'plus');

    await ensureAllowance(db, uid, 'plus', plan, new Date('2026-12-05T15:00:00Z'), 'manual');

    expect(await lotsOf(uid)).toEqual([
      ['2026-12', 'monthly', 1_000_000, '2027-03-05T15:00:00.000Z'],
    ]);
  });
});

import { ledgerSum, seedConversionRate, testDb, testUid } from '../testing/firestore';
import { creditAllowance, creditTopUp, readWallet } from './credits';
import { reserve } from './reservation';
import { reversePaymentCredits } from './reversal';

const db = testDb();
const NOW = new Date('2027-01-10T12:00:00Z');
const ACCUMULATION = { validityMonths: 3, capMultiplier: 2 };
const REF = { gatewayEventId: 'evt_r', gatewayObjectId: 'pi_r' };

beforeEach(async () => {
  await seedConversionRate(db, 'rate-1000', 1000);
});

/** Pacote `other` de 3.000 pontos e pacote `sub_a-2027-01-10` de 5.000 pontos (fator 1000). */
async function subscriberWallet(): Promise<string> {
  const uid = testUid();
  for (const [periodId, allowanceNanoUsd] of [
    ['other', 3_000_000_000],
    ['sub_a-2027-01-10', 5_000_000_000],
  ] as const) {
    await creditAllowance(db, {
      uid,
      periodId,
      allowanceNanoUsd,
      accumulation: ACCUMULATION,
      now: NOW,
    });
  }
  return uid;
}

function lot(wallet: Awaited<ReturnType<typeof readWallet>>, id: string) {
  return wallet.franchiseLots?.find((l) => l.id === id)?.micropoints;
}

async function entry(uid: string, reversalId: string) {
  return (await db.doc(`users/${uid}/ledger/${reversalId}_payment_reversal`).get()).data();
}

describe('reversePaymentCredits (#10)', () => {
  it('retira o saldo não usado dos pacotes daquela cobrança, uma vez, com lançamento rastreável', async () => {
    const uid = await subscriberWallet();
    const input = {
      uid,
      reversalId: 'reversal-pi_r',
      cause: 'refund' as const,
      lotIds: ['sub_a-2027-01-10', 'sub_a-2027-02-10'],
      reference: REF,
      now: NOW,
    };

    await reversePaymentCredits(db, input);
    await reversePaymentCredits(db, input);

    const wallet = await readWallet(db, uid);
    expect(lot(wallet, 'sub_a-2027-01-10')).toBe(0);
    expect(lot(wallet, 'other')).toBe(3_000_000_000);
    expect(await entry(uid, 'reversal-pi_r')).toMatchObject({
      type: 'payment_reversal',
      source: 'refund',
      amountMicropoints: -5_000_000_000,
      franchiseMicropoints: -5_000_000_000,
      topupMicropoints: 0,
      lotIds: ['sub_a-2027-01-10'],
      gatewayEventId: 'evt_r',
      gatewayObjectId: 'pi_r',
    });
    expect(await ledgerSum(db, uid)).toBe(3_000_000_000);
  });

  it('nunca deixa saldo negativo: o reservado fica coberto', async () => {
    const uid = await subscriberWallet();
    // Reserva de 7.500 pontos: sobra 500 pontos livres.
    await reserve(db, {
      planId: 'free',
      uid,
      requestId: 'em-andamento',
      worstCaseNanoUsd: 7_500_000_000,
      alternatives: [],
      now: NOW,
    });

    await reversePaymentCredits(db, {
      uid,
      reversalId: 'reversal-pi_h',
      cause: 'dispute',
      lotIds: ['sub_a-2027-01-10'],
      reference: REF,
      now: NOW,
    });

    const wallet = await readWallet(db, uid);
    expect(wallet.franchiseMicropoints + wallet.topupMicropoints).toBe(wallet.heldMicropoints);
    expect(await entry(uid, 'reversal-pi_h')).toMatchObject({
      source: 'dispute',
      amountMicropoints: -500_000_000,
    });
  });

  it('recarga: retira o que sobra dela no saldo de recarga, até o valor creditado', async () => {
    const uid = testUid();
    await creditTopUp(db, { uid, eventId: 'topup-cs_1', micropoints: 8_000_000 });
    await creditTopUp(db, { uid, eventId: 'manual-1', micropoints: 2_000_000 });

    await reversePaymentCredits(db, {
      uid,
      reversalId: 'reversal-pi_t',
      cause: 'refund',
      lotIds: [],
      topUpRequestId: 'topup-cs_1',
      reference: REF,
      now: NOW,
    });

    expect(await readWallet(db, uid)).toMatchObject({ topupMicropoints: 2_000_000 });
    expect(await entry(uid, 'reversal-pi_t')).toMatchObject({
      amountMicropoints: -8_000_000,
      topupMicropoints: -8_000_000,
      franchiseMicropoints: 0,
    });
  });

  it('sem saldo a retirar, grava o lançamento zerado (a reversão fica registrada)', async () => {
    const uid = testUid();

    await reversePaymentCredits(db, {
      uid,
      reversalId: 'reversal-pi_z',
      cause: 'refund',
      lotIds: ['sub_z-2027-01-10'],
      topUpRequestId: 'topup-inexistente',
      reference: REF,
      now: NOW,
    });

    expect(await entry(uid, 'reversal-pi_z')).toMatchObject({ amountMicropoints: 0 });
  });
});

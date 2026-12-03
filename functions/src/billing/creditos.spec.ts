import { bdDeTeste, semearFator, somaDoLedger, uidDeTeste } from '../testes/firestore';
import { ErroHttp } from '../erros';
import { creditarFranquia, creditarRecarga, lerCarteira } from './creditos';

const db = bdDeTeste();
const FATOR = 2857;

beforeEach(async () => {
  await semearFator(db, 'fator-teste', FATOR);
});

describe('lerCarteira', () => {
  it('devolve saldo zerado para quem ainda não tem lançamentos', async () => {
    expect(await lerCarteira(db, uidDeTeste())).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 0,
      heldMicropoints: 0,
    });
  });
});

describe('creditarFranquia', () => {
  it('cria o lançamento franquia convertido pelo fator vigente e credita a carteira', async () => {
    const uid = uidDeTeste();

    // US$ 0,01 × 2857 pontos/USD = 28,57 pontos
    await creditarFranquia(db, { uid, periodoId: '2026-12-02', franquiaNanoUsd: 10_000_000 });

    const lancamento = await db.doc(`users/${uid}/ledger/franquia-2026-12-02_franquia`).get();
    expect(lancamento.data()).toMatchObject({
      uid,
      type: 'franquia',
      requestId: 'franquia-2026-12-02',
      amountMicropoints: 28_570_000,
      franchiseMicropoints: 28_570_000,
      topupMicropoints: 0,
      costNanoUsd: null,
      conversionRateId: 'fator-teste',
      pointsPerUsd: FATOR,
      model: null,
      tokensIn: null,
      tokensOut: null,
    });
    expect(lancamento.get('createdAt')).toBeDefined();
    expect(await lerCarteira(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
  });

  it('é idempotente por período: repetir não credita de novo', async () => {
    const uid = uidDeTeste();
    const entrada = { uid, periodoId: '2026-12-02', franquiaNanoUsd: 10_000_000 };

    await creditarFranquia(db, entrada);
    await creditarFranquia(db, entrada);

    expect(await lerCarteira(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
    expect(await somaDoLedger(db, uid)).toBe(28_570_000);
  });

  it('completa só o que falta da franquia do período anterior (não acumula)', async () => {
    const uid = uidDeTeste();
    await creditarFranquia(db, { uid, periodoId: '2026-12-01', franquiaNanoUsd: 10_000_000 });
    await db.doc(`wallets/${uid}`).update({ franchiseMicropoints: 7_000_000 });

    await creditarFranquia(db, { uid, periodoId: '2026-12-02', franquiaNanoUsd: 10_000_000 });

    const lancamento = await db.doc(`users/${uid}/ledger/franquia-2026-12-02_franquia`).get();
    expect(lancamento.get('amountMicropoints')).toBe(21_570_000);
    expect(await lerCarteira(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
  });

  it('perdoa o saldo de franquia negativo ao completar a franquia cheia', async () => {
    const uid = uidDeTeste();
    await creditarFranquia(db, { uid, periodoId: '2026-12-01', franquiaNanoUsd: 10_000_000 });
    await db.doc(`wallets/${uid}`).update({ franchiseMicropoints: -1_000 });

    await creditarFranquia(db, { uid, periodoId: '2026-12-02', franquiaNanoUsd: 10_000_000 });

    expect(await lerCarteira(db, uid)).toMatchObject({ franchiseMicropoints: 28_570_000 });
  });

  it('falha fechado (503) quando não há fator vigente configurado', async () => {
    await db.doc('config/billing').delete();

    await expect(
      creditarFranquia(db, { uid: uidDeTeste(), periodoId: '2026-12-02', franquiaNanoUsd: 1 }),
    ).rejects.toMatchObject({ status: 503, code: 'FATOR_INDISPONIVEL' });
    await expect(
      creditarFranquia(db, { uid: uidDeTeste(), periodoId: '2026-12-02', franquiaNanoUsd: 1 }),
    ).rejects.toBeInstanceOf(ErroHttp);
  });
});

describe('creditarRecarga', () => {
  it('credita a recarga no saldo de recarga, idempotente pelo id do evento', async () => {
    const uid = uidDeTeste();

    await creditarRecarga(db, { uid, eventoId: 'evt-1', micropontos: 5_000_000 });
    await creditarRecarga(db, { uid, eventoId: 'evt-1', micropontos: 5_000_000 });

    const lancamento = await db.doc(`users/${uid}/ledger/evt-1_recarga`).get();
    expect(lancamento.data()).toMatchObject({
      type: 'recarga',
      amountMicropoints: 5_000_000,
      franchiseMicropoints: 0,
      topupMicropoints: 5_000_000,
      conversionRateId: 'fator-teste',
    });
    expect(await lerCarteira(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 5_000_000,
      heldMicropoints: 0,
    });
  });
});

import { bdDeTeste, semearFator, somaDoLedger, uidDeTeste } from '../testes/firestore';
import { acertar, type EntradaAcerto } from './acerto';
import { creditarFranquia, creditarRecarga, lerCarteira } from './creditos';
import { reservar } from './reserva';

const db = bdDeTeste();
const AGORA = new Date('2026-12-02T12:00:00Z');

// Fator 1000 pontos/USD: 1 nUSD = 1 microponto.
beforeEach(async () => {
  await semearFator(db, 'fator-1000', 1000);
});

interface Cenario {
  franquia?: number;
  recarga?: number;
  reserva: number;
}

async function prepararReserva({ franquia = 0, recarga = 0, reserva }: Cenario): Promise<string> {
  const uid = uidDeTeste();
  if (franquia > 0) {
    await creditarFranquia(db, { uid, periodoId: '2026-12-02', franquiaNanoUsd: franquia });
  }
  if (recarga > 0) {
    await creditarRecarga(db, { uid, eventoId: 'evt-1', micropontos: recarga });
  }
  await reservar(db, {
    uid,
    requestId: 'req-1',
    piorCasoNanoUsd: reserva,
    alternativas: [],
    agora: AGORA,
  });
  return uid;
}

function acerto(uid: string, extra: Partial<EntradaAcerto> = {}): EntradaAcerto {
  return {
    uid,
    requestId: 'req-1',
    costNanoUsd: 400,
    model: 'meta-llama/llama-3.1-8b-instruct',
    tokensIn: 20,
    tokensOut: 4,
    finishReason: 'stop',
    entregouTexto: true,
    ...extra,
  };
}

describe('acertar', () => {
  it('debita o custo real, devolve a diferença da reserva e grava o consumo', async () => {
    const uid = await prepararReserva({ recarga: 1_000, reserva: 600 });

    await acertar(db, acerto(uid));

    expect(await lerCarteira(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 600,
      heldMicropoints: 0,
    });
    const consumo = await db.doc(`users/${uid}/ledger/req-1_consumo`).get();
    expect(consumo.data()).toMatchObject({
      uid,
      type: 'consumo',
      requestId: 'req-1',
      amountMicropoints: -400,
      franchiseMicropoints: 0,
      topupMicropoints: -400,
      costNanoUsd: 400,
      conversionRateId: 'fator-1000',
      pointsPerUsd: 1000,
      model: 'meta-llama/llama-3.1-8b-instruct',
      tokensIn: 20,
      tokensOut: 4,
    });
    const reserva = await db.doc(`reservations/${uid}_req-1`).get();
    expect(reserva.data()).toMatchObject({ status: 'acertada', costNanoUsd: 400 });
  });

  it('usa o fator gravado na reserva, mesmo que o vigente mude antes do acerto', async () => {
    const uid = await prepararReserva({ recarga: 10_000, reserva: 600 });
    await semearFator(db, 'fator-2000', 2000);

    await acertar(db, acerto(uid));

    const consumo = await db.doc(`users/${uid}/ledger/req-1_consumo`).get();
    expect(consumo.data()).toMatchObject({
      amountMicropoints: -400,
      conversionRateId: 'fator-1000',
      pointsPerUsd: 1000,
    });
  });

  it('gasta a franquia antes da recarga', async () => {
    const uid = await prepararReserva({ franquia: 300, recarga: 1_000, reserva: 600 });

    await acertar(db, acerto(uid, { costNanoUsd: 500 }));

    expect(await lerCarteira(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 800,
      heldMicropoints: 0,
    });
    const consumo = await db.doc(`users/${uid}/ledger/req-1_consumo`).get();
    expect(consumo.data()).toMatchObject({
      amountMicropoints: -500,
      franchiseMicropoints: -300,
      topupMicropoints: -200,
    });
  });

  it('cobra o real acima da reserva e deixa o saldo de franquia negativo', async () => {
    const uid = await prepararReserva({ franquia: 100, reserva: 100 });

    await acertar(db, acerto(uid, { costNanoUsd: 150 }));

    expect(await lerCarteira(db, uid)).toEqual({
      franchiseMicropoints: -50,
      topupMicropoints: 0,
      heldMicropoints: 0,
    });
  });

  it('é idempotente por requestId: repetir o acerto não muda o saldo', async () => {
    const uid = await prepararReserva({ recarga: 1_000, reserva: 600 });

    await acertar(db, acerto(uid));
    await acertar(db, acerto(uid));

    expect(await lerCarteira(db, uid)).toMatchObject({ topupMicropoints: 600, heldMicropoints: 0 });
    expect(await somaDoLedger(db, uid)).toBe(600);
  });

  it('acertos simultâneos do mesmo requestId geram um só consumo', async () => {
    const uid = await prepararReserva({ recarga: 1_000, reserva: 600 });

    await Promise.all([
      acertar(db, acerto(uid)),
      acertar(db, acerto(uid)),
      acertar(db, acerto(uid)),
    ]);

    expect(await lerCarteira(db, uid)).toMatchObject({ topupMicropoints: 600, heldMicropoints: 0 });
    const ledger = await db.collection(`users/${uid}/ledger`).get();
    expect(ledger.docs.map((d) => d.id).sort()).toEqual(['evt-1_recarga', 'req-1_consumo']);
  }, 60_000);

  it('estorna integralmente a resposta vazia (raciocínio consumiu todo o max_tokens)', async () => {
    const uid = await prepararReserva({ franquia: 300, recarga: 1_000, reserva: 600 });

    await acertar(
      db,
      acerto(uid, { costNanoUsd: 500, finishReason: 'length', entregouTexto: false }),
    );

    expect(await lerCarteira(db, uid)).toEqual({
      franchiseMicropoints: 300,
      topupMicropoints: 1_000,
      heldMicropoints: 0,
    });
    const estorno = await db.doc(`users/${uid}/ledger/req-1_estorno`).get();
    expect(estorno.data()).toMatchObject({
      type: 'estorno',
      requestId: 'req-1',
      amountMicropoints: 500,
      franchiseMicropoints: 300,
      topupMicropoints: 200,
      costNanoUsd: 500,
      model: 'meta-llama/llama-3.1-8b-instruct',
    });
    expect((await db.doc(`users/${uid}/ledger/req-1_consumo`).get()).exists).toBe(true);
    expect(await somaDoLedger(db, uid)).toBe(1_300);
  });

  it.each([
    ['length', true],
    ['stop', false],
    [null, false],
  ])(
    'não estorna com finish_reason %s e texto entregue = %s',
    async (finishReason, entregouTexto) => {
      const uid = await prepararReserva({ recarga: 1_000, reserva: 600 });

      await acertar(db, acerto(uid, { finishReason, entregouTexto }));

      expect((await db.doc(`users/${uid}/ledger/req-1_estorno`).get()).exists).toBe(false);
      expect(await lerCarteira(db, uid)).toMatchObject({ topupMicropoints: 600 });
    },
  );

  it('falha sem reserva correspondente, sem gravar lançamento', async () => {
    const uid = uidDeTeste();

    await expect(acertar(db, acerto(uid))).rejects.toThrow('Reserva não encontrada');
    expect((await db.collection(`users/${uid}/ledger`).get()).empty).toBe(true);
  });

  it.each([Number.NaN, -1, 1.5])(
    'recusa custo inválido %s em vez de cobrar zero',
    async (custo) => {
      const uid = await prepararReserva({ recarga: 1_000, reserva: 600 });

      await expect(acertar(db, acerto(uid, { costNanoUsd: custo }))).rejects.toThrow(RangeError);
      expect(await lerCarteira(db, uid)).toMatchObject({ heldMicropoints: 600 });
    },
  );

  it('a soma dos lançamentos é igual ao saldo depois de vários acertos', async () => {
    const uid = uidDeTeste();
    await creditarFranquia(db, { uid, periodoId: '2026-12-02', franquiaNanoUsd: 700 });
    await creditarRecarga(db, { uid, eventoId: 'evt-1', micropontos: 2_000 });
    const custos = [250, 600, 90, 1_300];
    for (const [i, custo] of custos.entries()) {
      const requestId = `req-${String(i)}`;
      await reservar(db, { uid, requestId, piorCasoNanoUsd: 600, alternativas: [], agora: AGORA });
      await acertar(db, {
        ...acerto(uid, { costNanoUsd: custo }),
        requestId,
        ...(i === 2 ? { finishReason: 'length', entregouTexto: false } : {}),
      });
    }

    const carteira = await lerCarteira(db, uid);
    expect(carteira.heldMicropoints).toBe(0);
    expect(await somaDoLedger(db, uid)).toBe(
      carteira.franchiseMicropoints + carteira.topupMicropoints,
    );
    expect(carteira.franchiseMicropoints + carteira.topupMicropoints).toBe(
      700 + 2_000 - 250 - 600 - 1_300,
    );
  });
});

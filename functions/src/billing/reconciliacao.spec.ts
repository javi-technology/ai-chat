import type { ResultadoGeracao } from '../openrouter/geracao';
import { bdDeTeste, semearFator, uidDeTeste } from '../testes/firestore';
import { creditarRecarga, lerCarteira } from './creditos';
import { liberarReserva, marcarPendenteCusto, reconciliarReservas } from './reconciliacao';
import { reservar } from './reserva';

const db = bdDeTeste();
const AGORA = new Date('2026-12-02T12:00:00Z');
const MAX_TENTATIVAS = 10;

beforeEach(async () => {
  await semearFator(db, 'fator-1000', 1000);
});

async function reservaAberta(agora = AGORA): Promise<{ uid: string; requestId: string }> {
  const uid = uidDeTeste();
  const requestId = 'req-1';
  await creditarRecarga(db, { uid, eventoId: 'evt-1', micropontos: 1_000 });
  await reservar(db, { uid, requestId, piorCasoNanoUsd: 600, alternativas: [], agora });
  return { uid, requestId };
}

function consultaQueDevolve(porGeracao: Record<string, ResultadoGeracao>) {
  return vi.fn((generationId: string) =>
    Promise.resolve(porGeracao[generationId] ?? ({ tipo: 'sem_dado' } as const)),
  );
}

async function reserva(uid: string, requestId: string) {
  return (await db.doc(`reservations/${uid}_${requestId}`).get()).data();
}

describe('marcarPendenteCusto', () => {
  it('marca a reserva para a reconciliação, com o generationId e o texto entregue', async () => {
    const { uid, requestId } = await reservaAberta();

    await marcarPendenteCusto(db, { uid, requestId, generationId: 'gen-1', entregouTexto: true });

    expect(await reserva(uid, requestId)).toMatchObject({
      status: 'pendente_custo',
      generationId: 'gen-1',
      deliveredText: true,
    });
    expect(await lerCarteira(db, uid)).toMatchObject({ heldMicropoints: 600 });
  });
});

describe('liberarReserva', () => {
  it('devolve o bloqueio sem lançamento quando a chamada nem gerou custo', async () => {
    const { uid, requestId } = await reservaAberta();

    await liberarReserva(db, { uid, requestId });
    await liberarReserva(db, { uid, requestId });

    expect(await lerCarteira(db, uid)).toMatchObject({
      topupMicropoints: 1_000,
      heldMicropoints: 0,
    });
    expect(await reserva(uid, requestId)).toMatchObject({ status: 'liberada' });
    const ledger = await db.collection(`users/${uid}/ledger`).get();
    expect(ledger.docs.map((d) => d.id)).toEqual(['evt-1_recarga']);
  });
});

describe('reconciliarReservas', () => {
  it('acerta a reserva pendente pelo total_cost do /generation', async () => {
    const { uid, requestId } = await reservaAberta();
    await marcarPendenteCusto(db, { uid, requestId, generationId: 'gen-ok', entregouTexto: true });
    const consultar = consultaQueDevolve({
      'gen-ok': {
        tipo: 'custo',
        costNanoUsd: 450,
        model: 'google/gemini-2.5-flash-lite',
        tokensIn: 18,
        tokensOut: 70,
        finishReason: 'stop',
      },
    });

    await reconciliarReservas(db, { agora: AGORA, consultar, maxTentativas: MAX_TENTATIVAS });

    expect(consultar).toHaveBeenCalledWith('gen-ok');
    expect(await lerCarteira(db, uid)).toMatchObject({ topupMicropoints: 550, heldMicropoints: 0 });
    expect(await reserva(uid, requestId)).toMatchObject({ status: 'acertada' });
    const consumo = await db.doc(`users/${uid}/ledger/${requestId}_consumo`).get();
    expect(consumo.data()).toMatchObject({
      amountMicropoints: -450,
      model: 'google/gemini-2.5-flash-lite',
      tokensIn: 18,
      tokensOut: 70,
    });
  });

  it('sem custo ainda (404): conta a tentativa e mantém o saldo bloqueado, sem cobrar zero', async () => {
    const { uid, requestId } = await reservaAberta();
    await marcarPendenteCusto(db, { uid, requestId, generationId: 'gen-404', entregouTexto: true });
    const consultar = consultaQueDevolve({});

    await reconciliarReservas(db, { agora: AGORA, consultar, maxTentativas: MAX_TENTATIVAS });
    await reconciliarReservas(db, { agora: AGORA, consultar, maxTentativas: MAX_TENTATIVAS });

    expect(await reserva(uid, requestId)).toMatchObject({ status: 'pendente_custo', attempts: 2 });
    expect(await lerCarteira(db, uid)).toMatchObject({
      topupMicropoints: 1_000,
      heldMicropoints: 600,
    });
    expect((await db.doc(`users/${uid}/ledger/${requestId}_consumo`).get()).exists).toBe(false);
  });

  it('depois do limite de tentativas continua bloqueado e pendente (nunca vira zero)', async () => {
    const { uid, requestId } = await reservaAberta();
    await marcarPendenteCusto(db, { uid, requestId, generationId: 'gen-404', entregouTexto: true });
    const consultar = consultaQueDevolve({});

    for (let i = 0; i < 3; i++) {
      await reconciliarReservas(db, { agora: AGORA, consultar, maxTentativas: 2 });
    }

    expect(await reserva(uid, requestId)).toMatchObject({ status: 'pendente_custo', attempts: 3 });
    expect(await lerCarteira(db, uid)).toMatchObject({ heldMicropoints: 600 });
  });

  it('estorna a resposta vazia descoberta na reconciliação', async () => {
    const { uid, requestId } = await reservaAberta();
    await marcarPendenteCusto(db, {
      uid,
      requestId,
      generationId: 'gen-vazia',
      entregouTexto: false,
    });
    const consultar = consultaQueDevolve({
      'gen-vazia': {
        tipo: 'custo',
        costNanoUsd: 300,
        model: 'deepseek/deepseek-v4-flash',
        tokensIn: 93,
        tokensOut: 64,
        finishReason: 'length',
      },
    });

    await reconciliarReservas(db, { agora: AGORA, consultar, maxTentativas: MAX_TENTATIVAS });

    expect(await lerCarteira(db, uid)).toMatchObject({
      topupMicropoints: 1_000,
      heldMicropoints: 0,
    });
    expect((await db.doc(`users/${uid}/ledger/${requestId}_estorno`).get()).exists).toBe(true);
  });

  it('libera a reserva aberta vencida sem generationId (a chamada nem começou)', async () => {
    const { uid, requestId } = await reservaAberta(new Date('2026-12-01T00:00:00Z'));
    const consultar = consultaQueDevolve({});

    await reconciliarReservas(db, { agora: AGORA, consultar, maxTentativas: MAX_TENTATIVAS });

    expect(await reserva(uid, requestId)).toMatchObject({ status: 'liberada' });
    expect(await lerCarteira(db, uid)).toMatchObject({ heldMicropoints: 0 });
  });

  it('não mexe na reserva aberta dentro do prazo', async () => {
    const { uid, requestId } = await reservaAberta();
    const consultar = consultaQueDevolve({});

    await reconciliarReservas(db, { agora: AGORA, consultar, maxTentativas: MAX_TENTATIVAS });

    expect(await reserva(uid, requestId)).toMatchObject({ status: 'aberta' });
    expect(await lerCarteira(db, uid)).toMatchObject({ heldMicropoints: 600 });
  });
});

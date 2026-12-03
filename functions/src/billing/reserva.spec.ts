import type { Timestamp } from 'firebase-admin/firestore';
import { bdDeTeste, semearFator, uidDeTeste } from '../testes/firestore';
import { creditarRecarga, lerCarteira } from './creditos';
import { reservar } from './reserva';

const db = bdDeTeste();
const AGORA = new Date('2026-12-02T12:00:00Z');

// Fator 1000 pontos/USD: 1 nUSD = 1 microponto, para as contas ficarem legíveis.
beforeEach(async () => {
  await semearFator(db, 'fator-1000', 1000);
});

async function carteiraCom(micropontos: number): Promise<string> {
  const uid = uidDeTeste();
  await creditarRecarga(db, { uid, eventoId: 'saldo-inicial', micropontos });
  return uid;
}

describe('reservar', () => {
  it('bloqueia o pior caso convertido e cria a reserva aberta', async () => {
    const uid = await carteiraCom(1_000);

    const reserva = await reservar(db, {
      uid,
      requestId: 'req-1',
      piorCasoNanoUsd: 600,
      alternativas: [],
      agora: AGORA,
    });

    expect(reserva).toMatchObject({ heldMicropoints: 600, status: 'aberta' });
    expect(await lerCarteira(db, uid)).toEqual({
      franchiseMicropoints: 0,
      topupMicropoints: 1_000,
      heldMicropoints: 600,
    });
    const doc = await db.doc(`reservations/${uid}_req-1`).get();
    expect(doc.data()).toMatchObject({
      uid,
      requestId: 'req-1',
      heldMicropoints: 600,
      worstCaseNanoUsd: 600,
      conversionRateId: 'fator-1000',
      pointsPerUsd: 1000,
      status: 'aberta',
      generationId: null,
      attempts: 0,
    });
    // expiresAt = timeout da chatApi (900 s) + margem
    expect((doc.get('expiresAt') as Timestamp).toMillis()).toBeGreaterThan(
      AGORA.getTime() + 900_000,
    );
  });

  it('não gera lançamento no ledger: reserva é bloqueio, não consumo', async () => {
    const uid = await carteiraCom(1_000);

    await reservar(db, {
      uid,
      requestId: 'req-1',
      piorCasoNanoUsd: 600,
      alternativas: [],
      agora: AGORA,
    });

    const ledger = await db.collection(`users/${uid}/ledger`).get();
    expect(ledger.docs.map((d) => d.id)).toEqual(['saldo-inicial_recarga']);
  });

  it('é idempotente por requestId: o reenvio devolve a reserva existente', async () => {
    const uid = await carteiraCom(1_000);
    const entrada = {
      uid,
      requestId: 'req-1',
      piorCasoNanoUsd: 600,
      alternativas: [],
      agora: AGORA,
    };

    await reservar(db, entrada);
    const segunda = await reservar(db, entrada);

    expect(segunda.heldMicropoints).toBe(600);
    expect((await lerCarteira(db, uid)).heldMicropoints).toBe(600);
  });

  it('recusa com 402 SALDO_INSUFICIENTE e alternativas que cabem, sem bloquear nada', async () => {
    const uid = await carteiraCom(1_000);

    await expect(
      reservar(db, {
        uid,
        requestId: 'req-1',
        piorCasoNanoUsd: 1_001,
        alternativas: [
          { modelId: 'padrao', piorCasoNanoUsd: 900 },
          { modelId: 'premium', piorCasoNanoUsd: 50_000 },
          { modelId: 'basico', piorCasoNanoUsd: 100 },
        ],
        agora: AGORA,
      }),
    ).rejects.toMatchObject({
      status: 402,
      code: 'SALDO_INSUFICIENTE',
      detalhes: { alternativeModels: ['basico', 'padrao'], topupAvailable: false },
    });
    expect((await lerCarteira(db, uid)).heldMicropoints).toBe(0);
    expect((await db.doc(`reservations/${uid}_req-1`).get()).exists).toBe(false);
  });

  it('desconta o que já está reservado do saldo livre', async () => {
    const uid = await carteiraCom(1_000);
    await reservar(db, {
      uid,
      requestId: 'req-1',
      piorCasoNanoUsd: 600,
      alternativas: [],
      agora: AGORA,
    });

    await expect(
      reservar(db, {
        uid,
        requestId: 'req-2',
        piorCasoNanoUsd: 401,
        alternativas: [],
        agora: AGORA,
      }),
    ).rejects.toMatchObject({ code: 'SALDO_INSUFICIENTE' });
  });

  it('duas reservas simultâneas não estouram o saldo', async () => {
    const uid = await carteiraCom(1_000);

    const resultados = await Promise.allSettled(
      ['req-a', 'req-b', 'req-c'].map((requestId) =>
        reservar(db, { uid, requestId, piorCasoNanoUsd: 600, alternativas: [], agora: AGORA }),
      ),
    );

    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const recusadas = resultados.filter((r) => r.status === 'rejected');
    expect(recusadas).toHaveLength(2);
    for (const r of recusadas) {
      expect(r.reason).toMatchObject({ code: 'SALDO_INSUFICIENTE' });
    }
    expect((await lerCarteira(db, uid)).heldMicropoints).toBe(600);
  });
});

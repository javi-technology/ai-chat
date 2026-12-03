import { setGlobalOptions } from 'firebase-functions/v2';
import { onRequest } from 'firebase-functions/v2/https';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { defineSecret } from 'firebase-functions/params';
import { criarApp } from './app';
import { reconciliarReservas as reconciliar } from './billing/reconciliacao';
import { bd } from './firestore/bd';
import { consultarCustoGeracao } from './openrouter/geracao';

setGlobalOptions({ region: 'southamerica-east1' });

const openrouterApiKey = defineSecret('OPENROUTER_API_KEY');

/** Tentativas (uma por minuto) sem custo no `/generation` antes do alerta. */
const MAX_TENTATIVAS_RECONCILIACAO = 10;

export const chatApi = onRequest(criarApp());

export const reconciliarReservas = onSchedule(
  { schedule: 'every 1 minutes', secrets: [openrouterApiKey] },
  async () => {
    await reconciliar(bd(), {
      agora: new Date(),
      consultar: (generationId) =>
        consultarCustoGeracao(generationId, { apiKey: openrouterApiKey.value() }),
      maxTentativas: MAX_TENTATIVAS_RECONCILIACAO,
    });
  },
);

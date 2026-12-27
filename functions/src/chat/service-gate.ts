import type { Firestore } from 'firebase-admin/firestore';
import type { PlanId, ServicePause } from '@ai-chat/shared';
import { readCurrentConversionRate } from '../billing/conversion-rate';
import { expireLots } from '../billing/lots';
import {
  paidBalance,
  readWalletInTransaction,
  walletLots,
  withLots,
  type Wallet,
} from '../billing/wallet';
import { listModels, type CatalogEntry, type Plan } from '../catalog/catalog';
import { servicePausedError } from '../errors';
import { safetyDay } from '../safety/day';
import { readServicePause } from '../spend/limits';
import { minimumMessageMicropoints, planModels } from './active-models';

/** Modelos, fator e carteira que quem chama já leu (o `GET /catalog`). */
interface CatalogReads {
  models: readonly CatalogEntry[];
  pointsPerUsd: number;
  wallet: Wallet;
}

export interface ServiceGate {
  /** Pausa em vigor; com `paidBalance`, a conta é atendida com o saldo pago. */
  pause: ServicePause | null;
  /**
   * Conta Free atendida no nível 1 só com o saldo pago: a franquia e a imagem
   * grátis do dia ficam paradas até a meia-noite.
   */
  paidOnly: boolean;
}

/**
 * Resolve a pausa do nível 1 para a conta (#132, decisão do dono): param só a
 * franquia e a imagem grátis do Free, então quem tem saldo pago segue com ele
 * até o nível 2. Resto que não paga nem a menor mensagem do plano não conta
 * como saldo: a conta fica na pausa, que diz quando a franquia volta.
 */
export async function resolveServiceGate(
  db: Firestore,
  pause: ServicePause | null,
  { uid, plan, now, catalog }: { uid: string; plan: Plan; now: Date; catalog?: CatalogReads },
): Promise<ServiceGate> {
  if (pause?.scope !== 'free') return { pause, paidOnly: false };
  const [models, { wallet, pointsPerUsd }] = await Promise.all([
    catalog?.models ?? listModels(db),
    catalog ??
      db.runTransaction(
        async (tx) => ({
          wallet: await readWalletInTransaction(tx, db, uid),
          pointsPerUsd: (await readCurrentConversionRate(tx, db)).pointsPerUsd,
        }),
        { readOnly: true },
      ),
  ]);
  const minimum = minimumMessageMicropoints(
    models,
    planModels([plan]),
    plan.maxTokens,
    pointsPerUsd,
  );
  // Pacote vencido ainda sem baixa não conta, como na reserva.
  const { lots } = expireLots(walletLots(wallet), wallet.heldMicropoints, now.getTime());
  if (minimum === null || paidBalance(withLots(wallet, lots)) < minimum) {
    return { pause, paidOnly: false };
  }
  return { pause: { ...pause, paidBalance: true }, paidOnly: true };
}

/**
 * Recusa o envio com a pausa em vigor (`429 SERVICE_PAUSED`). Chamada antes de
 * franquia, cota, classificador e reserva: não há o que devolver ao usuário.
 * Devolve `paidOnly`, que quem chama repassa à reserva, e a pausa que o `start`
 * leva para a tela avisar que a franquia parou.
 *
 * Mensagens já em andamento terminam, e as que passaram por aqui ao mesmo
 * tempo só entram no contador no acerto. Por isso o gasto do dia pode passar
 * um pouco do limite.
 */
export async function requireServiceOpen(
  db: Firestore,
  { uid, planId, plan, now }: { uid: string; planId: PlanId; plan: Plan; now: Date },
): Promise<ServiceGate> {
  const gate = await resolveServiceGate(db, await readServicePause(db, { planId, now }), {
    uid,
    plan,
    now,
  });
  if (gate.pause !== null && !gate.paidOnly) {
    throw servicePausedError(gate.pause, safetyDay(now).secondsUntilReset);
  }
  return gate;
}

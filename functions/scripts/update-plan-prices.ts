// Atualiza os documentos plans/plus e plans/pro para os preços da #10
// (R$ 30 e R$ 90; anual pelo preço de 10 meses, #118) e, se informados, os ids dos
// preços da Stripe. Muda só esses campos (update), nunca recria o plano.
// Simulação (só mostra o que mudaria):
//   node functions/scripts/update-plan-prices.ts
// Aplicar (credenciais do gcloud de quem opera; nunca roda no CI):
//   STRIPE_PRICE_PLUS_MONTH=price_... STRIPE_PRICE_PLUS_YEAR=price_... \
//   STRIPE_PRICE_PRO_MONTH=price_... STRIPE_PRICE_PRO_YEAR=price_... \
//   node functions/scripts/update-plan-prices.ts --apply --project aichat-a7bbe
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
// Direto do arquivo: o Node não resolve o pacote @ai-chat/shared sem bundle.
import { PLAN_DEFINITIONS } from '../../shared/src/account.ts';
import { parsePlanPriceArgs, planPriceUpdates } from '../src/ops/plan-prices.ts';

const { apply, projectId } = parsePlanPriceArgs(process.argv.slice(2));
const updates = planPriceUpdates(process.env, PLAN_DEFINITIONS);
for (const { path, fields } of updates) console.info(path, JSON.stringify(fields));

if (!apply || projectId === null) {
  console.info('Simulação: nada gravado. Use --apply --project <id> para gravar.');
} else {
  const db = getFirestore(initializeApp({ projectId }));
  for (const { path, fields } of updates) await db.doc(path).update(fields);
  console.info(`Planos atualizados em ${projectId}.`);
}

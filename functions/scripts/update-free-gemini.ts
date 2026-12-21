// Aponta o Gemini do plano Free (plans/free.models.gemini) para o
// models/gemini-3-1-flash-lite, o mesmo do Plus (#125): o
// google/gemini-2.5-flash-lite não tem endpoint ZDR na OpenRouter. Muda só esse
// campo (update com precondição de updateTime), nunca recria o plano, e recusa
// se o modelo de destino não estiver pronto.
// Simulação (só mostra o que mudaria; lê o projeto informado):
//   node functions/scripts/update-free-gemini.ts --project aichat-a7bbe
// Aplicar (credenciais do gcloud de quem opera; nunca roda no CI):
//   node functions/scripts/update-free-gemini.ts --apply --project aichat-a7bbe
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { FREE_GEMINI_MODEL_ID, freeGeminiUpdate } from '../src/ops/free-gemini.ts';
import { parsePlanPriceArgs } from '../src/ops/plan-prices.ts';

const { apply, projectId } = parsePlanPriceArgs(process.argv.slice(2));
if (projectId === null) {
  console.info('Informe --project <id>: a simulação lê o plans/free do projeto.');
  process.exit(1);
}

const db = getFirestore(initializeApp({ projectId }));
const [plan, model] = await Promise.all([
  db.doc('plans/free').get(),
  db.doc(`models/${FREE_GEMINI_MODEL_ID}`).get(),
]);
const update = freeGeminiUpdate(plan.data(), model.data());

if (update === null) {
  console.info(`plans/free já usa ${FREE_GEMINI_MODEL_ID} em ${projectId}: nada a gravar.`);
} else {
  console.info(
    update.path,
    `models.gemini: ${update.from ?? '(ausente)'} → ${FREE_GEMINI_MODEL_ID}`,
  );
  if (!apply) {
    console.info('Simulação: nada gravado. Use --apply --project <id> para gravar.');
  } else {
    // O freeGeminiUpdate já recusou plano ausente; a guarda só satisfaz o tipo.
    if (plan.updateTime === undefined) throw new Error('plans/free sumiu durante a leitura.');
    // Plano editado depois da leitura: a gravação falha e nada muda.
    await db.doc(update.path).update(update.fields, { lastUpdateTime: plan.updateTime });
    console.info(`plans/free atualizado em ${projectId}.`);
  }
}

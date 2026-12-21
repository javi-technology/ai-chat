import type { PlanDefinition, PlanId } from '@ai-chat/shared';

/** Atualização parcial de um documento de plano (campos com caminho pontuado). */
export interface PlanPriceUpdate {
  path: 'plans/plus' | 'plans/pro';
  fields: Record<string, string | number>;
}

const STRIPE_PRICE_ID = /^price_[A-Za-z0-9_]+$/;

/**
 * Atualizações dos planos pagos para a #10: preços de exibição das
 * definições (`PLAN_DEFINITIONS`; R$ 30 e R$ 90; anual pelo preço de 10 meses, #118) e, quando
 * informados, os ids dos preços cadastrados na Stripe
 * (`STRIPE_PRICE_<PLANO>_<MONTH|YEAR>`). Só os campos listados mudam.
 */
export function planPriceUpdates(
  env: Readonly<Record<string, string | undefined>>,
  definitions: Readonly<Record<PlanId, PlanDefinition>>,
): PlanPriceUpdate[] {
  return (['plus', 'pro'] as const).map((planId) => {
    const definition = definitions[planId];
    const fields: Record<string, string | number> = {
      priceBrlCents: definition.priceBrlCents,
      annualPriceBrlCents: definition.annualPriceBrlCents,
    };
    for (const interval of ['month', 'year'] as const) {
      const name = `STRIPE_PRICE_${planId.toUpperCase()}_${interval.toUpperCase()}`;
      const value = env[name];
      if (value === undefined || value === '') continue;
      if (!STRIPE_PRICE_ID.test(value)) throw new Error(`${name} fora do formato price_…`);
      fields[`stripePriceIds.${interval}`] = value;
    }
    return { path: `plans/${planId}`, fields };
  });
}

/** Argumentos do script: simulação por padrão; `--apply` exige `--project`. */
export function parsePlanPriceArgs(args: readonly string[]): {
  apply: boolean;
  projectId: string | null;
} {
  const apply = args.includes('--apply');
  const index = args.indexOf('--project');
  const projectId = index >= 0 ? (args[index + 1] ?? null) : null;
  // `--project --apply` não pode virar o projeto "--apply" (#125).
  if (projectId?.startsWith('--')) throw new Error('--project exige o id do projeto em seguida.');
  if (apply && !projectId) throw new Error('--apply exige --project <id> explícito.');
  return { apply, projectId };
}

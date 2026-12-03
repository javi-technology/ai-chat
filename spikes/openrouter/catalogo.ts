// Spike da issue #3: catálogo de modelos e preços da OpenRouter agrupado em faixas.
// Script descartável, fora dos bundles. Não precisa de chave: `GET /api/v1/models` é público.
//
// Uso: node spikes/openrouter/catalogo.ts [--json caminho/saida.json]

import { writeFileSync } from 'node:fs';

const URL_MODELOS = 'https://openrouter.ai/api/v1/models';

/** Mensagem típica usada para comparar modelos: 1.000 tokens de entrada e 500 de saída. */
export const MENSAGEM_TIPICA = { tokensEntrada: 1000, tokensSaida: 500 } as const;

/** Teto (inclusivo) do custo da mensagem típica, em micro-USD, para cada faixa. */
export const TETOS_FAIXA_MICRO_USD = { Basico: 1_000, Padrao: 5_000, Avancado: 20_000 } as const;

export type Faixa = 'Basico' | 'Padrao' | 'Avancado' | 'Premium';

interface ModeloApi {
  id: string;
  name: string;
  context_length: number | null;
  pricing: { prompt: string; completion: string; [outro: string]: unknown };
  architecture?: { output_modalities?: string[] };
  endpoints?: string[];
  top_provider?: { max_completion_tokens: number | null };
}

export interface ModeloClassificado {
  id: string;
  contexto: number | null;
  maxSaida: number | null;
  /** Preço de 1 milhão de tokens, em micro-USD. */
  entradaMicroUsdPorMtok: number;
  saidaMicroUsdPorMtok: number;
  custoMensagemTipicaMicroUsd: number;
  faixa: Faixa;
}

export function faixaDoCusto(custoMicroUsd: number): Faixa {
  if (custoMicroUsd <= TETOS_FAIXA_MICRO_USD.Basico) return 'Basico';
  if (custoMicroUsd <= TETOS_FAIXA_MICRO_USD.Padrao) return 'Padrao';
  if (custoMicroUsd <= TETOS_FAIXA_MICRO_USD.Avancado) return 'Avancado';
  return 'Premium';
}

/** Preço em USD por token, ou `null` quando é "sem dado" (ausente, inválido ou variável = -1). */
function precoPorToken(valor: unknown): number | null {
  if (typeof valor !== 'string') return null;
  const numero = Number(valor);
  if (!Number.isFinite(numero) || numero < 0) return null;
  return numero;
}

// Variantes `:batch` não expõem `/chat/completions` e caem em `sem_chat_texto`.
type Motivo = 'preco_variavel_ou_ausente' | 'gratuito' | 'sem_chat_texto';

export function classificar(modelos: ModeloApi[]): {
  classificados: ModeloClassificado[];
  excluidos: { id: string; motivo: Motivo }[];
} {
  const classificados: ModeloClassificado[] = [];
  const excluidos: { id: string; motivo: Motivo }[] = [];

  for (const m of modelos) {
    const saiTexto = m.architecture?.output_modalities?.includes('text') ?? false;
    const temChat = m.endpoints?.includes('/api/v1/chat/completions') ?? false;
    if (!saiTexto || !temChat) {
      excluidos.push({ id: m.id, motivo: 'sem_chat_texto' });
      continue;
    }
    const entrada = precoPorToken(m.pricing.prompt);
    const saida = precoPorToken(m.pricing.completion);
    if (entrada === null || saida === null) {
      excluidos.push({ id: m.id, motivo: 'preco_variavel_ou_ausente' });
      continue;
    }
    if (entrada === 0 && saida === 0) {
      excluidos.push({ id: m.id, motivo: 'gratuito' });
      continue;
    }
    const custo = Math.round(
      (MENSAGEM_TIPICA.tokensEntrada * entrada + MENSAGEM_TIPICA.tokensSaida * saida) * 1e6,
    );
    classificados.push({
      id: m.id,
      contexto: m.context_length,
      maxSaida: m.top_provider?.max_completion_tokens ?? null,
      entradaMicroUsdPorMtok: Math.round(entrada * 1e12),
      saidaMicroUsdPorMtok: Math.round(saida * 1e12),
      custoMensagemTipicaMicroUsd: custo,
      faixa: faixaDoCusto(custo),
    });
  }

  classificados.sort((a, b) => a.custoMensagemTipicaMicroUsd - b.custoMensagemTipicaMicroUsd);
  return { classificados, excluidos };
}

async function main(): Promise<void> {
  const resposta = await fetch(URL_MODELOS);
  if (!resposta.ok) throw new Error(`GET /models respondeu ${String(resposta.status)}`);
  const corpo = (await resposta.json()) as { data: ModeloApi[] };
  const { classificados, excluidos } = classificar(corpo.data);

  const porFaixa = new Map<Faixa, ModeloClassificado[]>();
  for (const m of classificados) porFaixa.set(m.faixa, [...(porFaixa.get(m.faixa) ?? []), m]);

  const motivos = new Map<Motivo, number>();
  for (const e of excluidos) motivos.set(e.motivo, (motivos.get(e.motivo) ?? 0) + 1);

  const resumo = {
    obtidoEm: new Date().toISOString(),
    totalApi: corpo.data.length,
    classificados: classificados.length,
    excluidos: Object.fromEntries(motivos),
    faixas: Object.fromEntries(
      (['Basico', 'Padrao', 'Avancado', 'Premium'] as const).map((f) => {
        const lista = porFaixa.get(f) ?? [];
        const custos = lista.map((m) => m.custoMensagemTipicaMicroUsd);
        return [
          f,
          {
            quantidade: lista.length,
            minMicroUsd: custos[0] ?? null,
            medianaMicroUsd: custos[Math.floor(custos.length / 2)] ?? null,
            maxMicroUsd: custos.at(-1) ?? null,
          },
        ];
      }),
    ),
  };
  console.log(JSON.stringify(resumo, null, 2));

  const indice = process.argv.indexOf('--json');
  const destino = indice >= 0 ? process.argv[indice + 1] : undefined;
  if (destino) {
    writeFileSync(destino, JSON.stringify({ resumo, classificados, excluidos }, null, 2));
    console.log(`Catálogo completo gravado em ${destino}`);
  }
}

main().catch((erro: unknown) => {
  console.error(erro);
  process.exitCode = 1;
});

// Spike da issue #3: chamadas reais de chat completion na OpenRouter.
// Script descartável, fora dos bundles. Mede tokens, custo (micro-USD), latência até o primeiro
// token, efeito de `max_tokens`, cancelamento de stream e erros (429, modelo inválido, contexto
// estourado, fallback com `models`). O 402 não é provocado: está documentado na nota.
//
// Chave: só `OPENROUTER_API_KEY` do ambiente (secret do repositório no workflow
// `.github/workflows/spike-openrouter.yml`). O repositório é público: a saída nunca traz a chave,
// cabeçalhos, corpo de requisição nem saldo; só ids, status, códigos de erro, tokens, tempos e
// custos das chamadas do próprio spike.
//
// Uso: node spikes/openrouter/chat.ts [--json caminho/saida.json]
// Custo esperado do roteiro completo: bem abaixo de US$ 0,05 (prompts curtos, max_tokens baixo).

import { writeFileSync } from 'node:fs';

const BASE = 'https://openrouter.ai/api/v1';

const MODELO_BARATO = 'meta-llama/llama-3.1-8b-instruct';
const MODELO_BARATO_2 = 'deepseek/deepseek-v4-flash';
const MODELO_TOPO = 'anthropic/claude-fable-5.2';
const MODELO_TOPO_2 = 'openai/gpt-6.2-astra';
/** Provedor com cancelamento suportado (OpenAI) e um sem (Google), pela doc de streaming. */
const MODELO_ABORT_SUPORTADO = 'openai/gpt-4o-mini';
const MODELO_ABORT_SEM_SUPORTE = 'google/gemini-2.5-flash-lite';
const MODELO_GRATUITO = 'google/gemma-4-26b-a4b-it:free';

function lerChave(): string {
  const chave = process.env['OPENROUTER_API_KEY']?.trim();
  if (!chave) throw new Error('OPENROUTER_API_KEY ausente no ambiente');
  return chave;
}

/** Preenchida em `main()`; nunca é impressa. */
let CHAVE = '';

function cabecalhos(): Record<string, string> {
  return { Authorization: `Bearer ${CHAVE}`, 'Content-Type': 'application/json' };
}

const microUsd = (usd: number | undefined | null): number | null =>
  typeof usd === 'number' && Number.isFinite(usd) ? Math.round(usd * 1e6) : null;

interface Uso {
  prompt_tokens?: number;
  completion_tokens?: number;
  cost?: number;
  completion_tokens_details?: { reasoning_tokens?: number };
}

interface ResultadoStream {
  rotulo: string;
  modeloPedido: string;
  status: number;
  erroHttp?: ErroResumido | null;
  generationId?: string | undefined;
  modeloServido?: string | undefined;
  provedor?: string | undefined;
  msAteCabecalho: number;
  /** Primeiro delta de conteúdo visível. */
  msAtePrimeiroToken: number | null;
  /** Primeiro delta de qualquer tipo (conteúdo ou raciocínio). */
  msAtePrimeiroDelta: number | null;
  msTotal: number;
  caracteres: number;
  finishReason?: string | null;
  erroNoStream?: ErroResumido | null;
  tokensEntrada: number | null;
  tokensSaida: number | null;
  tokensRaciocinio: number | null;
  custoMicroUsd: number | null;
  abortado: boolean;
}

interface OpcoesStream {
  rotulo: string;
  modelo: string;
  mensagens: { role: 'system' | 'user'; content: string }[];
  maxTokens: number;
  /** Aborta depois de receber esta quantidade de caracteres de conteúdo. */
  abortarAposCaracteres?: number;
  /** Lista de fallback (`models`) no lugar de `model`. */
  modelos?: string[];
}

interface ErroApi {
  code?: unknown;
  message?: unknown;
  metadata?: { error_type?: unknown; provider_code?: unknown; reason?: unknown };
}

interface ErroResumido {
  code: unknown;
  message: unknown;
  errorType: unknown;
  providerCode: unknown;
}

/** Mantém só código, mensagem e tipo do erro; descarta metadados que podem trazer dados extras. */
function resumirErro(erro: ErroApi | undefined | null): ErroResumido | null {
  if (!erro) return null;
  return {
    code: erro.code,
    message: typeof erro.message === 'string' ? erro.message.slice(0, 300) : null,
    errorType: erro.metadata?.error_type ?? null,
    providerCode: erro.metadata?.provider_code ?? null,
  };
}

interface Chunk {
  id?: string;
  model?: string;
  provider?: string;
  error?: ErroApi;
  usage?: Uso;
  choices?: {
    delta?: { content?: string | null; reasoning?: string | null };
    finish_reason?: string | null;
  }[];
}

async function stream(op: OpcoesStream): Promise<ResultadoStream> {
  const controle = new AbortController();
  const inicio = performance.now();
  const corpo: Record<string, unknown> = {
    messages: op.mensagens,
    max_tokens: op.maxTokens,
    stream: true,
    // Pedido no DOD; a doc atual diz que está obsoleto e que o usage vem sempre.
    usage: { include: true },
  };
  if (op.modelos) corpo['models'] = op.modelos;
  else corpo['model'] = op.modelo;

  const resposta = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: cabecalhos(),
    body: JSON.stringify(corpo),
    signal: controle.signal,
  });
  const r: ResultadoStream = {
    rotulo: op.rotulo,
    modeloPedido: op.modelo,
    status: resposta.status,
    msAteCabecalho: Math.round(performance.now() - inicio),
    msAtePrimeiroToken: null,
    msAtePrimeiroDelta: null,
    msTotal: 0,
    caracteres: 0,
    tokensEntrada: null,
    tokensSaida: null,
    tokensRaciocinio: null,
    custoMicroUsd: null,
    abortado: false,
  };

  if (!resposta.ok || !resposta.body) {
    const corpoErro = (await resposta.json().catch(() => null)) as { error?: ErroApi } | null;
    r.erroHttp = resumirErro(corpoErro?.error);
    r.msTotal = Math.round(performance.now() - inicio);
    return r;
  }
  const decodificador = new TextDecoder();
  let pendente = '';
  try {
    for await (const pedaco of resposta.body) {
      pendente += decodificador.decode(pedaco, { stream: true });
      const linhas = pendente.split('\n');
      pendente = linhas.pop() ?? '';
      for (const linha of linhas) {
        // Comentários SSE (": OPENROUTER PROCESSING") e linhas vazias são ignorados.
        if (!linha.startsWith('data: ')) continue;
        const dado = linha.slice(6).trim();
        if (dado === '[DONE]') continue;
        const chunk = JSON.parse(dado) as Chunk;
        r.generationId ??= chunk.id;
        r.modeloServido ??= chunk.model;
        r.provedor ??= chunk.provider;
        if (chunk.error) r.erroNoStream = resumirErro(chunk.error);
        const escolha = chunk.choices?.[0];
        const texto = escolha?.delta?.content ?? '';
        if (texto.length > 0 || (escolha?.delta?.reasoning ?? '').length > 0) {
          r.msAtePrimeiroDelta ??= Math.round(performance.now() - inicio);
        }
        if (texto.length > 0) {
          r.msAtePrimeiroToken ??= Math.round(performance.now() - inicio);
          r.caracteres += texto.length;
        }
        if (escolha?.finish_reason) r.finishReason = escolha.finish_reason;
        if (chunk.usage) {
          r.tokensEntrada = chunk.usage.prompt_tokens ?? null;
          r.tokensSaida = chunk.usage.completion_tokens ?? null;
          r.tokensRaciocinio = chunk.usage.completion_tokens_details?.reasoning_tokens ?? null;
          r.custoMicroUsd = microUsd(chunk.usage.cost);
        }
        if (op.abortarAposCaracteres !== undefined && r.caracteres >= op.abortarAposCaracteres) {
          controle.abort();
          r.abortado = true;
          throw new Error('abortado de propósito');
        }
      }
    }
  } catch (erro) {
    if (!r.abortado) throw erro;
  }
  r.msTotal = Math.round(performance.now() - inicio);
  return r;
}

/** Campos de `/generation` que interessam ao ledger; o resto não vai para a saída pública. */
const CAMPOS_GERACAO = [
  'total_cost',
  'usage',
  'upstream_inference_cost',
  'cancelled',
  'finish_reason',
  'native_finish_reason',
  'tokens_prompt',
  'tokens_completion',
  'native_tokens_prompt',
  'native_tokens_completion',
  'native_tokens_reasoning',
  'provider_name',
  'latency',
  'generation_time',
] as const;

interface ConsultaGeracao {
  tentativas: number;
  msAteConsolidar: number;
  statusVistos: Record<string, number>;
  ultimoErro: ErroResumido | null;
  dados: Record<string, unknown> | null;
}

/** Consulta `/generation` até o custo consolidar (404 enquanto não está pronto). */
async function geracao(id: string, maxTentativas = 40): Promise<ConsultaGeracao> {
  const inicio = performance.now();
  const statusVistos: Record<string, number> = {};
  let ultimoErro: ErroResumido | null = null;
  for (let tentativa = 1; tentativa <= maxTentativas; tentativa++) {
    await new Promise((ok) => setTimeout(ok, 1500));
    const resposta = await fetch(`${BASE}/generation?id=${encodeURIComponent(id)}`, {
      headers: cabecalhos(),
    });
    const chaveStatus = String(resposta.status);
    statusVistos[chaveStatus] = (statusVistos[chaveStatus] ?? 0) + 1;
    const corpo = (await resposta.json().catch(() => null)) as {
      data?: Record<string, unknown>;
      error?: ErroApi;
    } | null;
    if (resposta.ok && corpo?.data) {
      const dados = Object.fromEntries(CAMPOS_GERACAO.map((c) => [c, corpo.data?.[c] ?? null]));
      return {
        tentativas: tentativa,
        msAteConsolidar: Math.round(performance.now() - inicio),
        statusVistos,
        ultimoErro,
        dados,
      };
    }
    ultimoErro = resumirErro(corpo?.error);
  }
  return {
    tentativas: maxTentativas,
    msAteConsolidar: Math.round(performance.now() - inicio),
    statusVistos,
    ultimoErro,
    dados: null,
  };
}

const PERGUNTA_CURTA = [{ role: 'user' as const, content: 'Diga "olá" e nada mais.' }];
const PERGUNTA_LONGA = [
  { role: 'user' as const, content: 'Conte de 1 a 200 por extenso, um número por linha.' },
];

/**
 * Segunda rodada (`--etapa 2`): a primeira não obteve `/generation` em 30 s e o fallback com id
 * inexistente parou em 400. Aqui: diagnóstico do `/generation`, custo após abort e fallback real.
 */
async function etapa2(): Promise<Record<string, unknown>> {
  const resultados: Record<string, unknown> = {};

  const normal = await stream({
    rotulo: 'normal',
    modelo: MODELO_BARATO,
    mensagens: PERGUNTA_CURTA,
    maxTokens: 16,
  });
  resultados['normal'] = {
    stream: normal,
    generation: normal.generationId ? await geracao(normal.generationId) : null,
  };

  const abortos = [];
  for (const modelo of [MODELO_ABORT_SUPORTADO, MODELO_ABORT_SEM_SUPORTE]) {
    const r = await stream({
      rotulo: 'abort',
      modelo,
      mensagens: PERGUNTA_LONGA,
      maxTokens: 400,
      abortarAposCaracteres: 60,
    });
    abortos.push({ stream: r, generation: r.generationId ? await geracao(r.generationId) : null });
  }
  resultados['abort'] = abortos;

  // Fallback de verdade: o gratuito respondeu 429 do provedor em toda a rajada da etapa 1.
  resultados['fallback'] = await stream({
    rotulo: 'fallback-429',
    modelo: '(lista)',
    modelos: [MODELO_GRATUITO, MODELO_BARATO],
    mensagens: PERGUNTA_CURTA,
    maxTokens: 8,
  });
  return resultados;
}

async function main(): Promise<void> {
  CHAVE = lerChave();
  if (
    process.argv.includes('--etapa') &&
    process.argv[process.argv.indexOf('--etapa') + 1] === '2'
  ) {
    const saida = JSON.stringify(await etapa2(), null, 2);
    const i = process.argv.indexOf('--json');
    const destino = i >= 0 ? process.argv[i + 1] : undefined;
    if (destino) writeFileSync(destino, saida);
    return;
  }
  const resultados: Record<string, unknown> = {};

  // 1. Confere a chave (sem custo). Só o gasto acumulado é lido, para calcular a diferença no
  // fim; saldo e limites não entram na saída (repositório público).
  const chave = await fetch(`${BASE}/key`, { headers: cabecalhos() });
  if (chave.status === 401) throw new Error('401: secret ausente, inválido ou sem permissão');
  const dadosChave = (await chave.json()) as { data?: Record<string, unknown> };
  const usoAntes = dadosChave.data?.['usage'];
  resultados['chave'] = {
    status: chave.status,
    is_free_tier: dadosChave.data?.['is_free_tier'],
  };

  // 2. Latência até o primeiro token e custo: 3 rodadas em dois baratos e dois de topo.
  const latencias: ResultadoStream[] = [];
  for (const modelo of [MODELO_BARATO, MODELO_BARATO_2, MODELO_TOPO, MODELO_TOPO_2]) {
    for (let i = 1; i <= 3; i++) {
      latencias.push(
        await stream({
          rotulo: `ttft-${String(i)}`,
          modelo,
          mensagens: PERGUNTA_CURTA,
          maxTokens: 64,
        }),
      );
    }
  }
  resultados['latencia'] = latencias;

  // 3. Mensagem "típica" curta para conferir custo real x preço de tabela.
  const tipica = await stream({
    rotulo: 'mensagem-tipica',
    modelo: MODELO_BARATO,
    mensagens: [
      { role: 'system', content: 'Você é um assistente útil. Responda em português do Brasil.' },
      { role: 'user', content: 'Explique em um parágrafo o que é inflação.' },
    ],
    maxTokens: 300,
  });
  resultados['mensagemTipica'] = {
    stream: tipica,
    generation: tipica.generationId ? await geracao(tipica.generationId) : null,
  };

  // 4. Efeito de max_tokens: mesmo pedido longo com teto 16 e 128.
  resultados['maxTokens'] = [
    await stream({
      rotulo: 'max-16',
      modelo: MODELO_BARATO,
      mensagens: PERGUNTA_LONGA,
      maxTokens: 16,
    }),
    await stream({
      rotulo: 'max-128',
      modelo: MODELO_BARATO,
      mensagens: PERGUNTA_LONGA,
      maxTokens: 128,
    }),
  ];

  // 5. Cancelamento: aborta após ~60 caracteres e confere no /generation se cobrou e quanto.
  const abortos = [];
  for (const modelo of [MODELO_ABORT_SUPORTADO, MODELO_ABORT_SEM_SUPORTE]) {
    const r = await stream({
      rotulo: 'abort',
      modelo,
      mensagens: PERGUNTA_LONGA,
      maxTokens: 400,
      abortarAposCaracteres: 60,
    });
    abortos.push({ stream: r, generation: r.generationId ? await geracao(r.generationId) : null });
  }
  resultados['abort'] = abortos;

  // 6. Modelo inexistente (pré-stream).
  resultados['modeloInvalido'] = await stream({
    rotulo: 'modelo-invalido',
    modelo: 'javi-tech/modelo-que-nao-existe',
    mensagens: PERGUNTA_CURTA,
    maxTokens: 8,
  });

  // 7. Fallback com `models`: primeiro inexistente, depois o barato.
  resultados['fallback'] = await stream({
    rotulo: 'fallback',
    modelo: '(lista)',
    modelos: ['javi-tech/modelo-que-nao-existe', MODELO_BARATO],
    mensagens: PERGUNTA_CURTA,
    maxTokens: 8,
  });

  // 8. Contexto acima do limite (131.072 tokens no modelo barato): ~200 mil palavras.
  resultados['contextoEstourado'] = await stream({
    rotulo: 'contexto-estourado',
    modelo: MODELO_BARATO,
    mensagens: [{ role: 'user', content: `${'casa '.repeat(200_000)}\nResponda ok.` }],
    maxTokens: 8,
  });

  // 9. 429 provocado em modelo gratuito (20 req/min por chave), custo zero.
  const rajada = await Promise.all(
    Array.from({ length: 25 }, async () => {
      const resposta = await fetch(`${BASE}/chat/completions`, {
        method: 'POST',
        headers: cabecalhos(),
        body: JSON.stringify({ model: MODELO_GRATUITO, messages: PERGUNTA_CURTA, max_tokens: 1 }),
      });
      const corpo = resposta.ok
        ? null
        : resumirErro(
            ((await resposta.json().catch(() => null)) as { error?: ErroApi } | null)?.error,
          );
      if (resposta.ok) await resposta.body?.cancel();
      return {
        status: resposta.status,
        retryAfter: resposta.headers.get('retry-after'),
        rateLimitReset: resposta.headers.get('x-ratelimit-reset'),
        corpo,
      };
    }),
  );
  const porStatus: Record<string, number> = {};
  for (const r of rajada) porStatus[String(r.status)] = (porStatus[String(r.status)] ?? 0) + 1;
  resultados['provocar429'] = { porStatus, primeiroErro: rajada.find((r) => r.status !== 200) };

  // 10. Custo do spike: diferença do gasto acumulado da chave (pode atrasar alguns segundos).
  await new Promise((ok) => setTimeout(ok, 10_000));
  const depois = (await (await fetch(`${BASE}/key`, { headers: cabecalhos() })).json()) as {
    data?: Record<string, unknown>;
  };
  const usoDepois = depois.data?.['usage'];
  resultados['custoDoSpikeMicroUsd'] =
    typeof usoAntes === 'number' && typeof usoDepois === 'number'
      ? microUsd(usoDepois - usoAntes)
      : null;

  const saida = JSON.stringify(resultados, null, 2);
  console.log(saida);
  const indice = process.argv.indexOf('--json');
  const destino = indice >= 0 ? process.argv[indice + 1] : undefined;
  if (destino) writeFileSync(destino, saida);
}

main().catch((erro: unknown) => {
  console.error(erro instanceof Error ? erro.message : 'erro desconhecido');
  process.exitCode = 1;
});

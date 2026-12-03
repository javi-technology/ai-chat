# Spike: integração com a OpenRouter (issue #3)

Medições reais feitas em 03/12/2026 (UTC) para dar base ao ledger, à reserva e à cota descritos no
[ADR 0001](../adr/0001-stack-e-arquitetura.md). Valores em **micro-USD** (µUSD, 1 µUSD =
US$ 0,000001), como no ledger.

## Resumo

- **Custo total do spike: ≈ 5.900 µUSD (US$ 0,006)**, 1,2% do teto de US$ 0,50. Quase tudo veio
  das 6 chamadas nos modelos de topo (≈ 5.670 µUSD).
- **Custo por mensagem** (mensagem típica de 1.000 tokens de entrada e 500 de saída, preço de
  tabela): mediana de 350 µUSD no Básico, 2.350 no Padrão, 8.000 no Avançado e 35.000 no Premium
  (≈ 1 : 7 : 23 : 100). Medido de verdade: uma resposta de um parágrafo no Llama 3.1 8B custou
  5 µUSD; um "olá" no Claude Fable 5.2 custou 1.200 a 1.700 µUSD, por causa dos tokens de
  raciocínio.
- **Latência até o primeiro token** (runner do GitHub nos EUA): ~150 ms no modelo barato,
  ~1,9 s a 2,4 s nos de topo.
- **`usage` sempre vem no último chunk** do stream; `usage: {include: true}` está obsoleto e não
  tem efeito (doc oficial). **No abort não há `usage`**: o custo só sai do `GET /generation`, que
  responde 404 por alguns segundos.
- **Abort cobra o que o provedor gerou, não o que o usuário viu.** Com provedor que suporta
  cancelamento (OpenAI), `cancelled: true` e cobrança só do gerado; sem suporte (Google), a geração
  segue e a cobrança passou do que foi entregue.
- **Erros observados**: modelo inexistente e contexto estourado dão `400` antes do stream, sem
  custo; modelo `:free` deu `429` do provedor em 25 de 25 chamadas; fallback com `models` contornou o
  `429`. `402` e `5xx` não foram reproduzidos (ver [Erros](#erros-e-fallback)).

## Como foi medido

O script e o workflow **foram removidos da árvore** depois da medição, por decisão do dono do
projeto. Ficam no commit `957561ba1f1ec91dcb1d3052e5f0f61e2d7cc250` da branch `issue-3` (também
acessível pelo PR da issue #3):

- `spikes/openrouter/catalogo.ts`: `GET /api/v1/models` (público) e classificação em faixas;
- `spikes/openrouter/chat.ts`: chamadas de chat; `--etapa 2` roda só a segunda rodada;
- `.github/workflows/spike-openrouter.yml`: roda os dois com `OPENROUTER_API_KEY` vindo do secret do
  repositório e publica o JSON como artifact.

Para recuperar: `git show 957561b:spikes/openrouter/chat.ts` (ou `git checkout 957561b -- spikes`).
Node 22.18+ roda `.ts` direto: `node spikes/openrouter/chat.ts --json resultados.json`.

Runs (repositório público; o JSON só traz métricas, ids de modelo e erros):

- rodada 1: <https://github.com/javi-technology/ai-chat/actions/runs/47004097909>
- rodada 2: <https://github.com/javi-technology/ai-chat/actions/runs/47004535436>

Parâmetros para repetir:

| Experimento               | Modelo(s)                                                              | Prompt (resumo)                             | `max_tokens` |
| ------------------------- | ---------------------------------------------------------------------- | ------------------------------------------- | ------------ |
| Latência, 3 rodadas cada  | `meta-llama/llama-3.1-8b-instruct`, `deepseek/deepseek-v4-flash`, `anthropic/claude-fable-5.2`, `openai/gpt-6.2-astra` | "Diga olá e nada mais" (16 a 93 tokens)     | 64           |
| Mensagem típica           | `meta-llama/llama-3.1-8b-instruct`                                     | system curto + "explique inflação em um parágrafo" | 300   |
| Efeito de `max_tokens`    | `meta-llama/llama-3.1-8b-instruct`                                     | "conte de 1 a 200 por extenso"              | 16 e 128     |
| Abort após ~60 caracteres | `openai/gpt-4o-mini`, `google/gemini-2.5-flash-lite`                   | "conte de 1 a 200 por extenso"              | 400          |
| Contexto estourado        | `meta-llama/llama-3.1-8b-instruct` (131.072 tokens)                    | "casa " × 200.000 (~250 mil tokens)         | 8            |
| Modelo inexistente        | `javi-tech/modelo-que-nao-existe`                                      | "olá"                                       | 8            |
| Rajada para `429`         | `google/gemma-4-26b-a4b-it:free`, 25 chamadas em paralelo              | "olá"                                       | 1            |
| Fallback                  | `models: [gemma :free, llama 3.1 8b]`                                  | "olá"                                       | 8            |

Endpoints: `POST /api/v1/chat/completions` com `stream: true` e `usage: {include: true}`,
`GET /api/v1/generation?id=`, `GET /api/v1/key` (só `is_free_tier` e o gasto acumulado, para
calcular o custo do spike; saldo e limites não foram publicados), `GET /api/v1/models`.

## Catálogo e faixas

`GET /api/v1/models` devolveu 467 modelos. Os preços vêm em **USD por token, como string**.

Critério das faixas: custo de uma **mensagem típica de 1.000 tokens de entrada e 500 de saída**
pelo preço de tabela, em µUSD:

| Faixa    | Teto (µUSD por mensagem típica) | Modelos | Mín.   | Mediana | Máx.    | Exemplos (µUSD)                                                     |
| -------- | ------------------------------- | ------- | ------ | ------- | ------- | ------------------------------------------------------------------- |
| Básico   | ≤ 1.000                         | 152     | 30     | 350     | 1.000   | Llama 3.1 8B (90), DeepSeek V4 Flash (180), Claude Haiku 5.5 (350), GPT-4o mini (450) |
| Padrão   | ≤ 5.000                         | 107     | 1.040  | 2.350   | 5.000   | GPT-5 mini (1.250), Gemini 3.8 Flash (2.888)                        |
| Avançado | ≤ 20.000                        | 79      | 5.250  | 8.000   | 20.000  | Claude Sonnet 5.5 (7.000), Claude Opus 5.5 (14.000), GPT-5.5 (20.000) |
| Premium  | > 20.000                        | 16      | 28.000 | 35.000  | 120.000 | GPT-6.2 Astra e Claude Fable 5.2 (28.000), GPT-5.5 Pro (120.000)    |

Fora das faixas (113):

- **90 sem chat de texto**: modelos de imagem/áudio/vídeo e todas as variantes `:batch` (não
  expõem `/chat/completions`);
- **13 gratuitos** (`:free` e `openrouter/free`);
- **10 com preço `-1`**: roteadores (`openrouter/auto`, `~.../latest` de roteamento etc.), cujo
  preço só se conhece depois. Para o produto, `-1` é **"sem dado"**, nunca zero: não entram no
  catálogo, porque a reserva precisa de preço.

Outros campos de `pricing` que afetam o pior caso: `overrides` (85 modelos; ex.: GPT-6.2 Astra Pro
dobra o preço acima de 272 mil tokens de entrada), `internal_reasoning` (37), `input_cache_read`
(344) e `input_cache_write` (116). A sincronização diária (`sincronizarModelos`) precisa guardar
esses campos, não só `prompt` e `completion`.

## Streaming, tokens e custo

- O último chunk antes de `[DONE]` traz `usage` com `prompt_tokens`, `completion_tokens`,
  `completion_tokens_details.reasoning_tokens` e `cost` (USD, float). Veio em todas as chamadas
  completas, como diz a doc: o parâmetro `usage: {include: true}` está **obsoleto e sem efeito**
  ([usage accounting](https://openrouter.ai/docs/cookbook/administration/usage-accounting.md)).
  Mandar o parâmetro não atrapalha; só não dependa dele.
- O primeiro chunk traz `id` (`gen-...`, o `generationId`), `model` (o modelo que **de fato**
  respondeu) e `provider`.
- O stream intercala comentários SSE (`: OPENROUTER PROCESSING`), que o parser precisa ignorar.
- `GET /generation` mostra duas contagens: `tokens_*` (normalizadas pela OpenRouter) e
  `native_tokens_*` (as do provedor, que são as cobradas). No Llama: 37 normalizados × 20 nativos de
  entrada. O ledger deve guardar os **nativos** (são os mesmos do `usage` do stream).
- Custo real × tabela bate: Fable 5.2 com 21 tokens de entrada e 39 de saída = 21 × 8 + 39 × 40 =
  1.728 µUSD de tabela, `cost` = 1.711 µUSD.

Custos medidos (µUSD, `usage.cost` arredondado):

| Chamada                               | Entrada | Saída (raciocínio) | Custo       |
| ------------------------------------- | ------- | ------------------ | ----------- |
| Llama 3.1 8B, "olá"                   | 20      | 4 (0)              | 1 (real 0,55) |
| Llama 3.1 8B, parágrafo sobre inflação | 47     | 103 (0)            | 5           |
| DeepSeek V4 Flash, "olá"              | 93      | 54 a 64 (47 a 62)  | 33 a 38     |
| GPT-6.2 Astra, "olá"                  | 16      | 6 (0)              | 364         |
| Claude Fable 5.2, "olá"               | 21      | 27 a 39 (23 a 35)  | 1.236 a 1.711 |

**Raciocínio pesa.** Em modelos com raciocínio, os tokens de raciocínio contam como saída, são
cobrados e consomem `max_tokens`: no DeepSeek V4 Flash, 2 de 3 respostas a "diga olá" gastaram os
64 tokens raciocinando e voltaram **vazias** (`finish_reason: "length"`), mas cobradas.

## Latência até o primeiro token

Medida num **runner do GitHub Actions (EUA)**, não no Brasil; precisa ser reconferida a partir de
`southamerica-east1` em produção. 3 rodadas por modelo, `max_tokens` 64.

| Modelo (provedor servido)           | Até os cabeçalhos | Até o 1º token de texto | Mediana |
| ----------------------------------- | ----------------- | ----------------------- | ------- |
| Llama 3.1 8B (DeepInfra)            | 93 a 178 ms       | 131, 144, 209 ms        | 144 ms  |
| DeepSeek V4 Flash (Relace)          | 345 a 689 ms      | 1º delta de raciocínio 345, 478, 805 ms; texto só em 1 de 3 (970 ms) | 478 ms (delta) |
| GPT-6.2 Astra (OpenAI)              | 298 a 410 ms      | 1.654, 1.893, 2.193 ms  | 1.893 ms |
| Claude Fable 5.2 (Google)           | 1.285 a 1.429 ms  | 2.033, 2.387, 2.692 ms  | 2.387 ms |

Para a interface: nos modelos de raciocínio, o primeiro sinal de vida é o delta de raciocínio; vale
mostrar "pensando…" em vez de esperar o texto.

## Efeito de `max_tokens`

Mesmo pedido longo ("conte de 1 a 200 por extenso") no Llama 3.1 8B:

| `max_tokens` | Saída       | `finish_reason` | Custo  |
| ------------ | ----------- | --------------- | ------ |
| 16           | 16 tokens   | `length`        | 1 µUSD |
| 128          | 128 tokens  | `length`        | 6 µUSD |

A resposta para exatamente no teto e a cobrança é pelos tokens gerados, não pelo teto. O teto vale
para saída **incluindo raciocínio** (ver DeepSeek acima).

## Truncamento de contexto

Pedido de ~250 mil tokens para um modelo de 131.072: **`400` antes do stream, sem custo**, com a
mensagem "This endpoint's maximum context length is 131072 tokens. However, you requested about
250042 tokens…". A OpenRouter **não trunca sozinha** (a mensagem sugere o plugin de compressão de
contexto, que não foi testado). O truncamento ou resumo por plano (bloco 1 das regras) é
responsabilidade nossa, antes de chamar.

## Cancelamento de stream

Abort depois de ~60 caracteres, com `max_tokens` 400, e consulta ao `GET /generation`:

| Modelo (provedor)                         | Visto pelo cliente | `cancelled` | Tokens cobrados (nativos) | Custo cobrado |
| ----------------------------------------- | ------------------ | ----------- | ------------------------- | ------------- |
| GPT-4o mini (OpenAI, cancela)             | 61 caracteres      | `true`      | 14 entrada, 17 saída      | 12,2 µUSD     |
| Gemini 2.5 Flash Lite (Google AI Studio, não cancela) | 158 caracteres | `false` | 18 entrada, 70 saída | 29,5 µUSD |

- **O stream abortado não traz `usage`**: o custo só existe no `/generation`. Isso confirma o
  desenho do ADR (reserva `pendente_custo` + `reconciliarReservas`).
- **O `/generation` demora a consolidar**: na rodada 2, `404 "Generation … not found"` nas 4
  primeiras consultas e `200` após ~8 s. Na rodada 1, 20 consultas em 30 s não chegaram a `200`
  (o status não foi registrado nessa rodada). A reconciliação precisa tolerar dezenas de segundos de
  atraso e tratar `404` como "ainda sem dado", não como erro.
- **Cobra-se o gerado pelo provedor, não o entregue.** A doc de streaming lista os provedores que
  param a geração no abort (OpenAI, Anthropic, DeepInfra, DeepSeek, xAI, Together…) e os que não
  param (**Google, Google AI Studio, AWS Bedrock, Groq, Mistral**…). No Gemini, 70 tokens nativos
  cobrados contra o que foi mostrado. O Claude Fable 5.2 foi servido pelo **Google** nas 3 rodadas,
  ou seja, um abort no modelo mais caro pode ser cobrado até o fim.
  ([streaming, stream cancellation](https://openrouter.ai/docs/api_reference/streaming.md))

## Erros e fallback

Observados:

| Caso                                | Resultado                                                                 | Custo |
| ----------------------------------- | ------------------------------------------------------------------------- | ----- |
| Modelo inexistente                  | `400` antes do stream, `"... is not a valid model ID"` (não é 404)        | 0     |
| `models` com um id inexistente      | `400` na requisição inteira; **o fallback não pula id inválido**          | 0     |
| Contexto acima do limite            | `400` antes do stream (acima)                                             | 0     |
| 25 chamadas paralelas em `:free`    | `429` em todas, `"Provider returned error"`, sem `Retry-After` nem `X-RateLimit-*` | 0 |
| `models: [gemma :free, llama 8B]`   | `200` servido pelo Llama (chunk `model` = `meta-llama/llama-3.1-8b-instruct`) | 1 µUSD |

O `429` veio do **provedor** do modelo gratuito, já na primeira chamada, não do limite de 20/min da
OpenRouter. Nos erros observados, `error.metadata.error_type` não veio preenchido, apesar de a doc o
apresentar como campo estável; o código deve tratar `error.code` (HTTP) como fonte principal.

Não reproduzidos (documentados pela doc oficial):

- **`402`** (não provocado: exigiria zerar o saldo ou estourar o orçamento da conta). Pela
  [doc de limites](https://openrouter.ai/docs/api_reference/limits.md#handling-402-errors), o
  `error.metadata.limit_source` diz a causa: `openrouter_credits` (saldo da conta não cobre, ou um
  pedido sozinho é maior que o orçamento em voo), `openrouter_key_limit` (teto da chave) ou
  `openrouter_in_flight_budget` (soma das requisições em andamento; vem com `Retry-After`). O
  orçamento em voo estima cada pedido como **entrada + `max_tokens`** e vale para contas pré-pagas
  com saldo baixo. Saldo negativo dá `402` até em modelo gratuito.
- **`5xx`**: `502` (modelo fora do ar ou resposta inválida), `503` (nenhum provedor atende às
  restrições de roteamento), `408` (timeout). Antes do primeiro byte vêm como status HTTP e a
  OpenRouter já tenta outro provedor; **depois do `200`**, qualquer erro chega como chunk SSE com
  `error` no topo e `finish_reason: "error"`, e o status continua `200`
  ([errors and debugging](https://openrouter.ai/docs/api_reference/errors-and-debugging.md)).
  A doc também avisa que, sem conteúdo gerado, o provedor ainda pode cobrar a entrada.

Proposta de tratamento:

| Situação                                            | Ação                                                                                        |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `400` modelo inválido                               | Não repetir; libera a reserva; registra aviso e tira o modelo do catálogo na sincronização.  |
| `400` contexto                                      | Não deveria acontecer (truncamos antes); se acontecer, libera a reserva e pede novo chat.    |
| `402` `openrouter_in_flight_budget`                 | Uma nova tentativa após `Retry-After`; depois, erro temporário ao usuário.                  |
| `402` `openrouter_credits` / `openrouter_key_limit` | Não repetir; libera a reserva; `503` ao usuário ("serviço temporariamente indisponível"); alerta de operação (saldo da OpenRouter, bloco 8). Afeta todos os usuários ao mesmo tempo. |
| `429`, `502`, `503` antes do stream                 | Mandar `models` com 1 ou 2 alternativas **da mesma faixa ou mais baratas**; a OpenRouter troca sozinha. |
| Erro no meio do stream (`finish_reason: "error"`)   | Não repetir automaticamente (o usuário já viu texto); grava como `interrompida` e acerta pelo `/generation`. |

## Impacto no ledger e na cota

- **Fonte do custo**: `usage.cost` do último chunk no caminho normal; `GET /generation`
  (`total_cost`) no abort, na desconexão e em qualquer stream sem `usage`. Na chamada em que
  havia os dois, bateram (0,554 µUSD no `/generation`, 1 µUSD no stream depois do arredondamento do
  script).
- **Arredondamento para µUSD**: mensagens no Básico custam **menos de 1 µUSD** (o "olá" no Llama
  custou 0,554 µUSD; o stream mostrou 1 depois de arredondar). Com inteiros em µUSD, a regra de
  arredondamento por lançamento (arredondar para cima, ou guardar em nano-USD) muda o custo do
  plano Free. Decisão para a issue do `billing`, não tomada aqui.
- **Modelo cobrado ≠ modelo pedido**: com `models`, quem responde vem no campo `model` do chunk.
  O lançamento deve registrar o modelo servido, e a reserva deve usar o preço do **mais caro** da
  lista.
- **Pior caso da reserva**: entrada estimada + `max_tokens` × preço de saída, com o `max_tokens`
  cobrindo também o raciocínio, e aplicando `overrides` quando a entrada passa do limiar do modelo.
  O `max_tokens` por plano também limita o `402` de orçamento em voo da própria OpenRouter.
- **Abort**: confirmado que o custo do abort não está disponível na hora. A reserva fica
  `pendente_custo` e a reconciliação acerta com o `total_cost`, que pode ser **maior que o texto
  entregue** em provedores sem cancelamento. Pela regra "cobra o custo real", o usuário paga isso;
  alternativa a decidir: preferir provedores que cancelam (`provider.order`/`provider.ignore`) nos
  modelos caros.
- **Reconciliação**: `/generation` dá `404` por pelo menos ~8 s e chegou a passar de 30 s; o
  `expiresAt` e o limite de `attempts` precisam cobrir alguns minutos.
- **Cota do Free**: os modelos `:free` falharam com `429` em todas as 25 chamadas, então nem como
  fallback são confiáveis; confirma que o Free deve usar modelos pagos do Básico. Uma mensagem
  típica no Llama 3.1 8B custa ~90 µUSD pela tabela; 30 mensagens por dia ≈ 2.700 µUSD/dia
  (US$ 0,08 por mês por usuário ativo), sem contar a taxa de 5,5% na compra de créditos.
- **Pesos das faixas**: as medianas dão ≈ 1 : 7 : 23 : 100 entre Básico, Padrão, Avançado e
  Premium, perto do "~1 / ~5 / ~20 pontos" das regras de negócio para as três primeiras faixas.

## Custo do spike

| Item                                                    | µUSD    |
| ------------------------------------------------------- | ------- |
| Rodada 1: 12 chamadas de latência                       | 5.780   |
| Rodada 1: mensagem típica, `max_tokens`, 2 aborts       | ≈ 55    |
| Rodada 1: erros (`400`, `429`)                          | 0       |
| Rodada 2: chamada normal, 2 aborts, fallback            | ≈ 43    |
| Catálogo (`GET /models`, público)                       | 0       |
| **Total**                                               | **≈ 5.900 (US$ 0,006)** |

Conferência: a diferença do gasto acumulado da chave na rodada 1 foi 5.422 µUSD, um pouco abaixo da
soma das chamadas, porque o gasto da chave leva alguns segundos para consolidar (o mesmo atraso do
`/generation`).

## Pendências

- `402` e `5xx` não reproduzidos (motivos acima); validar em produção com alerta e log.
- Latência medida nos EUA; reconferir de `southamerica-east1`.
- Plugin de compressão de contexto e `provider.order` para preferir provedores que cancelam: não
  testados.
- Regra de arredondamento do custo em µUSD: decidir na issue do `billing`.

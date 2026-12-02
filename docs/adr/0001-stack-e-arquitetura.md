# ADR 0001: Stack e arquitetura inicial

- **Status:** proposto (aguardando aprovação do dono na issue #1)
- **Data:** 2026-12-02
- **Issue:** #1

## Contexto

O repositório só tem `docs/`. A stack escolhida aqui vale para todas as
issues seguintes. O bloco 1 de `docs/regras-de-negocio-chat-ia.md` já está
decidido e define requisitos técnicos:

- pontos internos ancorados no custo real devolvido pela OpenRouter
  (`usage: {include: true}`), guardado como inteiro em micro-USD;
- livro-razão (ledger) imutável, só inserção, com tipo (franquia, recarga,
  consumo, estorno), valor, id da requisição, modelo, tokens, custo em USD e
  câmbio; o saldo é a soma dos lançamentos;
- reserva do pior caso antes do envio e acerto pelo custo real depois;
  streaming interrompido cobra só o que foi gerado;
- `max_tokens` e teto de custo por mensagem definidos por plano.

`docs/analise-monetizacao-chat-ia.md` acrescenta: os modelos `:free` da
OpenRouter têm limite por chave (20 req/min, 1.000 req/dia), não por usuário,
então o plano Free usa modelos pagos baratos com cota diária por usuário; a
OpenRouter cobra 5,5% na compra de créditos.

**Baseline do MVP** que a arquitetura precisa atender:

1. login com e-mail verificado;
2. chat com streaming;
3. histórico de conversas (listar, renomear, apagar);
4. seleção de modelo por faixa (Básico, Padrão, Avançado, Premium) com custo
   indicativo;
5. débito de pontos com ledger;
6. plano Free com cota diária.

Fora do MVP até o bloco 7 ser decidido: anexos, memória, busca na web e
geração de imagem. Pagamento (bloco 5) também não entra no baseline, mas a
arquitetura precisa ter onde encaixá-lo.

Restrições do dono: tudo em pt-BR, TDD no código, segredos só em variáveis de
ambiente, issues no repositório sem board.

## Requisitos que decidem a arquitetura

- **Dinheiro sem corrida:** duas requisições simultâneas do mesmo usuário não
  podem gastar o mesmo saldo nem a mesma cota.
- **Ledger auditável:** lançamentos imutáveis, consultáveis por SQL, com
  idempotência por id de requisição.
- **Streaming longo:** respostas de modelos de raciocínio passam de 60 s; o
  transporte e a hospedagem não podem cortar a conexão no meio.
- **Latência do primeiro token:** o servidor não pode ter cold start de
  segundos no caminho do chat.
- **Custo fixo baixo:** o plano Free não gera receita; a infraestrutura ociosa
  precisa custar poucos dólares por mês.

## Opções consideradas

### 1. Forma da aplicação

| Opção | Prós | Contras |
|---|---|---|
| **A. Angular SPA + API Node (Express) num só deploy** (o servidor serve o build estático e a API na mesma origem) | Reusa o que o dono domina (Angular, Express); um container, um deploy; mesma origem dispensa CORS e permite cookie de sessão `HttpOnly`; separação clara front/back no código | Dois projetos no monorepo (workspaces) |
| B. Angular SPA e API em deploys separados (ex.: SPA no Firebase Hosting, API em outro lugar) | Front em CDN | CORS, cookie entre domínios ou token no `localStorage`; dois pipelines; nenhum ganho real no MVP |
| C. Next.js (app único React com rotas de API) | Um framework só | Troca Angular por React sem motivo de produto; streaming longo em função serverless da Vercel esbarra em limite de duração |
| D. Angular + Azure Functions + SQL Server (como no `secretaria-monorepo`) | Stack conhecida | Functions no plano de consumo têm cold start e suporte a streaming HTTP menos maduro; SQL Server gerenciado não tem camada gratuita equivalente para produção; custo fixo maior que o necessário |

### 2. Banco de dados

| Opção | Prós | Contras |
|---|---|---|
| **A. PostgreSQL** | Transação ACID com `SELECT ... FOR UPDATE`, `CHECK` e `UNIQUE` resolvem corrida e idempotência no próprio banco; ledger e relatórios são SQL simples (`SUM`, `GROUP BY`); Postgres gerenciado barato (Neon) e local via Docker | Exige migrações versionadas |
| B. Firestore (como no `dindin`) | Dono já conhece; Auth integrado | Sem constraint nem `SUM` transacional; saldo exige contador mantido à mão em transação otimista com retry; auditoria e relatórios do ledger viram exportação para outro lugar; custo por leitura cresce com o histórico |
| C. SQL Server (como no `secretaria-monorepo`) | Dono já conhece | Mesmas garantias do Postgres, mas sem opção gerenciada barata comparável; licença e imagem local mais pesadas |

### 3. Transporte do streaming

| Opção | Prós | Contras |
|---|---|---|
| **A. SSE sobre `POST` (resposta `text/event-stream` lida com `fetch` + `ReadableStream`)** | É o mesmo formato que a OpenRouter devolve; HTTP comum, passa por qualquer proxy; cancelar = abortar o `fetch`; sem estado de conexão para gerenciar | Unidirecional (não precisamos de mais); `EventSource` nativo não serve (só `GET`), então o cliente usa `fetch` |
| B. WebSocket | Bidirecional | Nada no MVP precisa de canal bidirecional; exige protocolo próprio de mensagens, heartbeat, reconexão e afinidade de sessão no proxy; mais código para o mesmo resultado |

### 4. Autenticação com e-mail verificado

| Opção | Prós | Contras |
|---|---|---|
| **A. Better Auth (biblioteca no próprio servidor, tabelas no Postgres)** | Usuário no mesmo banco do ledger (chave estrangeira real, uma transação só); e-mail/senha com verificação e reset prontos; sem fornecedor extra; cookie de sessão `HttpOnly` | Somos responsáveis por operar a autenticação (atualizar a lib, rate limit de login) |
| B. Firebase Auth (como no `dindin`) | Dono já conhece; verificação de e-mail e provedores sociais prontos; grátis no volume do MVP | Usuário fica fora do banco: o servidor valida ID token a cada requisição e espelha o usuário no Postgres; mais um fornecedor e um projeto GCP |
| C. Clerk / Auth0 | Tela pronta | Custo por usuário ativo cresce com o Free; dados de usuário fora |

### 5. Hospedagem

| Opção | Prós | Contras |
|---|---|---|
| **A. Fly.io, 1 máquina sempre ligada na região `gru` (São Paulo) + Neon Postgres** | Container comum; sem limite de duração de requisição para SSE; sem cold start no caminho do chat; perto do usuário brasileiro; custo previsível de poucos dólares | Conta nova em dois fornecedores; Fly não tem camada gratuita |
| B. Google Cloud Run + Neon (ou Cloud SQL) | Camada gratuita mensal; dono já tem conta GCP pelo Firebase; suporta streaming | Cold start de segundos se `min-instances=0`; manter uma instância quente custa mais que a máquina do Fly |
| C. Render | Simples | Plano grátis dorme após inatividade (cold start de dezenas de segundos); plano pago mais caro que o Fly para o mesmo porte |
| D. Vercel / Netlify (serverless) | Deploy fácil do front | Funções com limite de duração atrapalham respostas longas; não combina com servidor Express |

## Decisão

### Stack

- **Linguagem:** TypeScript em tudo, Node.js 22 LTS.
- **Monorepo** com npm workspaces:
  - `apps/web`: Angular (versão estável atual), SPA, testes com Vitest + jsdom;
  - `apps/api`: Express 5, validação com `zod`, log estruturado com `pino`,
    testes com Vitest + Supertest contra Postgres real (Docker);
  - `packages/contracts`: schemas `zod` dos payloads, fonte única do contrato
    entre web e api (sem código gerado editado à mão).
- **Banco:** PostgreSQL 17, acesso com Drizzle ORM e migrações versionadas no
  repositório (`drizzle-kit`). SQL explícito onde houver lock.
- **Autenticação:** Better Auth com e-mail/senha e verificação obrigatória
  antes do primeiro chat (**pendente de decisão**, ver abaixo).
- **E-mail transacional:** Resend (3.000 e-mails/mês, 100/dia no plano
  grátis); Mailpit no ambiente local.
- **OpenRouter:** chamada HTTP direta à API compatível com OpenAI
  (`/api/v1/chat/completions` com `stream: true` e `usage: {include: true}`),
  parser `eventsource-parser`. Sem SDK.
- **Sem Redis e sem fila no MVP.** O Postgres faz lock, idempotência e
  agendamento leve (ver jobs).

### Diagrama de componentes

```mermaid
flowchart LR
  U[Navegador<br/>Angular SPA] -- "HTTPS: REST + SSE (POST)<br/>cookie de sessão" --> API

  subgraph Fly["Fly.io — região gru (1 container)"]
    API[Express API<br/>+ arquivos estáticos do SPA]
    JOBS[Jobs em processo<br/>reconciliação, catálogo]
    API --- JOBS
  end

  API -- "SQL (TLS)" --> DB[(Neon Postgres<br/>users, conversations, messages,<br/>wallets, reservations, ledger_entries,<br/>models, conversion_rates)]
  JOBS --> DB
  API -- "stream chat/completions" --> OR[OpenRouter]
  JOBS -- "GET /generation, GET /models" --> OR
  API -- "e-mail de verificação" --> RS[Resend]
  PG[Gateway de pagamento<br/>bloco 5, fora do MVP] -. "webhook idempotente → lançamento 'recarga'" .-> API
```

### Onde vivem os lançamentos e o saldo

Tudo no Postgres, no mesmo banco das conversas.

- **`ledger_entries`** (só inserção): `id`, `user_id`, `type`
  (`franquia` | `recarga` | `consumo` | `estorno`), `amount_points` (inteiro com
  sinal, na menor unidade de ponto), `cost_micro_usd` (inteiro), `conversion_rate_id`,
  `request_id`, `model`, `tokens_in`, `tokens_out`, `created_at`.
  - `UNIQUE (request_id, type)`: o mesmo acerto não entra duas vezes.
  - O papel de banco da aplicação recebe só `INSERT` e `SELECT` nessa tabela,
    e um trigger rejeita `UPDATE`/`DELETE`. Correção é um lançamento de
    `estorno`, nunca edição.
- **`wallets`** (uma linha por usuário): `balance_points` e `held_points`.
  É a materialização do saldo (`balance_points` = soma dos lançamentos) e a
  **linha de lock** do usuário. É atualizada na mesma transação de cada
  lançamento; um job compara com `SUM(ledger_entries)` e alerta divergência.
- **`reservations`**: `request_id` (PK), `user_id`, `held_points`, `status`
  (`aberta` | `acertada` | `pendente_custo`), `generation_id` da OpenRouter,
  `expires_at`. Reserva não é lançamento no ledger: é um bloqueio temporário
  de saldo; o ledger só recebe o consumo real.
- **`conversion_rates`**: fator pontos/USD versionado (revisão mensal do bloco
  1); cada lançamento aponta para o fator usado.

### Onde saldo e cota são serializados

Toda mutação de dinheiro passa por um único módulo (`billing`) e acontece numa
transação Postgres que começa travando a carteira do usuário:

```sql
BEGIN;
SELECT balance_points, held_points FROM wallets WHERE user_id = $1 FOR UPDATE;
-- decide, insere em reservations/ledger_entries, atualiza wallets
COMMIT;
```

- **Reserva:** com o lock, verifica `balance_points - held_points >= pior_caso`;
  se cobre, incrementa `held_points` e insere a reserva. Se não cobre, responde
  `402` com `code: 'SALDO_INSUFICIENTE'` e as alternativas (modelo mais barato,
  recarga), sem chamar a OpenRouter. Uma segunda requisição simultânea do
  mesmo usuário espera o lock e já enxerga o `held_points` da primeira.
- **Acerto:** com o lock, insere o lançamento `consumo` com o custo real,
  diminui `balance_points` pelo real e `held_points` pela reserva, marca a
  reserva como `acertada`. Se o custo real passar da reserva (estimativa de
  tokens de entrada errada), cobra o real e registra aviso no log; o saldo pode
  ficar levemente negativo e a próxima reserva falha.
- **Defesa em profundidade:** `CHECK (held_points >= 0)`, `UNIQUE` de
  idempotência no ledger e `request_id` gerado pelo cliente (UUID por envio),
  então um reenvio da mesma mensagem não reserva duas vezes.
- **Cota diária do Free:** modelada como franquia em pontos, não como contador
  de mensagens. No primeiro envio do dia (fuso `America/Sao_Paulo`), dentro da
  mesma transação com lock, o `billing` insere o lançamento `franquia` do dia
  com `request_id = 'franquia:<user_id>:<AAAA-MM-DD>'`; o `UNIQUE` garante uma
  franquia por dia mesmo com requisições simultâneas. Não há cron de cota. O
  que acontece com a sobra do dia anterior (expira ou acumula) depende do
  bloco 2; a estrutura atende os dois casos (expiração vira um lançamento de
  ajuste no mesmo momento).

Postgres em `READ COMMITTED` com `FOR UPDATE` na linha da carteira basta: o
lock é por usuário, então usuários diferentes não disputam entre si.

### Streaming, cancelamento, reconexão e cobrança

Fluxo de `POST /api/conversations/:id/messages` (resposta `text/event-stream`):

1. Valida sessão, plano, modelo e `max_tokens` do plano.
2. Reserva o pior caso (transação acima) e grava a mensagem do usuário.
3. Abre o stream na OpenRouter com um `AbortController` ligado ao fechamento
   da conexão do cliente (`req.on('close')`).
4. Repassa os deltas ao cliente como eventos SSE (`delta`, `done`, `error`)
   e acumula o texto no servidor. Envia comentário SSE a cada 15 s para o
   proxy não fechar a conexão ociosa durante raciocínio longo.
5. No fim (normal, cancelado ou erro), grava a mensagem do assistente com
   `status` (`completa` | `interrompida` | `erro`) e faz o acerto.

**Cancelamento:** o botão "parar" aborta o `fetch` no navegador; o servidor
percebe o `close`, aborta a chamada à OpenRouter, grava o texto parcial como
`interrompida` e acerta. Não há endpoint separado de cancelamento.

**Desconexão no meio (aba fechada, rede caiu):** mesmo caminho do
cancelamento. A geração é abortada; não seguimos gerando para ninguém ler.

**Cobrança quando o stream é interrompido:** o chunk final com `usage` não
chega. O servidor guarda o `id` da geração (vem no primeiro chunk) e consulta
`GET /api/v1/generation?id=...`, que devolve o custo real cobrado pela
OpenRouter. Esse valor vira o lançamento `consumo`, o que cumpre "streaming
interrompido cobra só o que foi gerado". Se a consulta ainda não tiver dado
(a OpenRouter leva alguns segundos para consolidar), a reserva fica
`pendente_custo` e o saldo continua bloqueado; o job de reconciliação tenta
de novo. Ausência de custo nunca vira cobrança zero.

**Reconexão:** não há retomada de stream no MVP. Como a desconexão aborta a
geração, ao voltar o cliente recarrega a conversa e vê a resposta parcial
marcada como interrompida, com opção de "regenerar". Retomada de stream
(geração desacoplada da conexão) só entra se houver demanda e exigiria fila.

**Queda do servidor no meio:** a reserva fica `aberta` até `expires_at`; o job
de reconciliação a acerta pela consulta à `/generation` (se houver
`generation_id`) ou a libera se a chamada à OpenRouter não chegou a começar.

### Jobs

Rodam dentro do processo da API com `setInterval`, protegidos por
`pg_try_advisory_lock` para não rodar em dobro se houver mais de uma máquina:

- **Reconciliação de reservas** (a cada minuto): acerta `pendente_custo` e
  expiradas; após N tentativas sem custo, alerta no log em vez de inventar
  valor.
- **Catálogo de modelos** (diário): sincroniza `GET /api/v1/models` (preço por
  token) na tabela `models`; a faixa de cada modelo é configuração nossa. O
  custo indicativo por faixa é calculado a partir desse preço.
- **Conferência do ledger** (diário): `wallets.balance_points` contra
  `SUM(ledger_entries.amount_points)` por usuário.

### Ambiente local

`docker compose up` sobe:

- `postgres:17` (com volume) — banco de desenvolvimento e de testes;
- `axllent/mailpit` — captura os e-mails de verificação em `localhost:8025`.

A API e o front rodam com `npm run dev` fora do Docker (recarga rápida). As
variáveis ficam em `.env` local (fora do git); o repositório traz só
`.env.example` com nomes e valores fictícios. `OPENROUTER_API_KEY` vem do
shell. Os testes de integração da API usam o Postgres do compose, num schema
recriado por execução.

### Deploy

- **App:** imagem Docker única (build do Angular + API) no Fly.io, região
  `gru`, 1 máquina `shared-cpu-1x` sempre ligada (`min_machines_running = 1`),
  `fly deploy` a partir do GitHub Actions em merge na `main`.
- **Banco:** Neon na região AWS São Paulo, branch `main` para produção e
  branches efêmeras para preview se necessário.
- **Segredos:** `fly secrets` (OpenRouter, Better Auth, Resend, URL do banco).
- **CI:** GitHub Actions com lint, testes (Postgres como service container) e
  build.

### Custo estimado de infraestrutura (plano Free, MVP)

Preços consultados em dez/2026; confirmar nas páginas oficiais antes de
contratar.

| Item | Plano | Custo/mês |
|---|---|---|
| Fly.io, 1× `shared-cpu-1x` 256 MB | pay-as-you-go | ~US$ 2,19 (preço de referência; 512 MB, se necessário, cerca do dobro) |
| Neon Postgres | Free (100 CU-h/projeto, scale-to-zero após 5 min) | US$ 0 |
| Neon Postgres, quando sair do Free | Launch (US$ 0,106/CU-h + US$ 0,35/GB-mês, sem mínimo) | ~US$ 5–20 conforme uso |
| Resend | Free (3.000/mês, 100/dia) | US$ 0 |
| Domínio | anual | ~US$ 1 (rateado) |
| **Total fixo** | | **~US$ 3–5/mês** |

A infraestrutura é pequena perto da inferência. Exemplo ilustrativo (não é
preço de catálogo): modelo barato a US$ 0,10/M tokens de entrada e US$ 0,40/M
de saída, mensagem com 2.000 tokens de entrada e 500 de saída custa
~US$ 0,0004; um usuário Free que use 30 mensagens todo dia custa ~US$ 0,36/mês
de modelo, mais 5,5% da OpenRouter. O teto real por usuário é a franquia
diária em pontos, que o bloco 2 vai fixar.

## Comparação com a stack que o dono já usa

| Peça | `dindin` (Angular + Express/Firebase) | `secretaria-monorepo` (Angular + Azure Functions + SQL Server) | ai-chat |
|---|---|---|---|
| Front | Angular | Angular | **Reusa Angular** — o dono domina, e o chat não pede nada que o Angular não faça |
| Back | Express | Azure Functions | **Reusa Express**, em servidor contínuo — streaming longo e sem cold start; Functions de consumo não atendem bem SSE de minutos |
| Banco | Firestore | SQL Server | **Não reusa: Postgres** — ledger e saldo precisam de transação com lock, constraint e `SUM`; Firestore não oferece; SQL Server ofereceria, mas sem opção gerenciada barata |
| Auth | Firebase Auth | — | **Pendente** — recomendação é Better Auth para o usuário morar no mesmo banco do ledger; Firebase Auth é alternativa viável |
| Hospedagem | Firebase/GCP | Azure | **Pendente** — recomendação é Fly.io + Neon; Cloud Run é a alternativa se o dono preferir ficar no GCP |

## Pendente de decisão (dono)

1. **Autenticação:** Better Auth no próprio Postgres (recomendado) ou reusar
   Firebase Auth do jeito do `dindin`?
2. **Hospedagem paga:** criar conta no Fly.io (~US$ 2–5/mês, recomendado) ou
   usar Cloud Run na conta GCP existente (camada gratuita, mas com cold start
   ou custo de instância quente)?
3. **Banco:** criar conta no Neon (Free, recomendado) ou outro Postgres
   gerenciado?
4. **E-mail:** criar conta no Resend e usar qual domínio de envio?

## Consequências

- Uma linguagem (TypeScript) e um deploy só; o dono reaproveita Angular e
  Express.
- Corrida de saldo e cota resolvida no banco, por usuário, sem Redis nem fila.
  O custo é que toda mutação de dinheiro precisa passar pelo módulo `billing`
  com lock; código que alterar `wallets` fora dele é bug.
- O Postgres vira ponto único de falha do chat: sem banco não há reserva, e
  sem reserva não há chamada à OpenRouter (falha fechada, de propósito).
- SSE com abort no fechamento simplifica a cobrança, mas não há retomada de
  resposta após queda de rede.
- Jobs em processo funcionam com uma máquina; com várias, o advisory lock
  evita duplicidade. Se surgir trabalho pesado (anexos, bloco 7), entra uma
  fila (ex.: `pg-boss`, ainda no Postgres).
- Pagamento (bloco 5) entra como webhook na mesma API, idempotente pelo id do
  evento do gateway, gerando lançamento `recarga`/`franquia`.

## Riscos

- **Latência:** cold start do Neon Free (scale-to-zero após 5 min) soma
  algumas centenas de ms na primeira requisição após ociosidade. Mitigação: o
  plano Launch permite desligar o scale-to-zero quando houver tráfego.
  OpenRouter roteia para provedores fora do Brasil; o primeiro token depende
  mais do modelo que da nossa infraestrutura.
- **Indisponibilidade de modelo:** erro antes do primeiro token libera a
  reserva e devolve `code: 'MODELO_INDISPONIVEL'` com sugestão de outro modelo
  da mesma faixa; fallback automático depende do bloco 8.
- **Cancelamento na OpenRouter:** nem todo provedor interrompe a geração ao
  abortar o stream; nesses, a OpenRouter cobra a resposta inteira. Como
  debitamos o custo informado por `/generation`, o usuário paga o que nós
  pagamos, mas pode ver cobrança maior que o texto exibido. Precisa de aviso
  na interface ou de absorver a diferença (decisão de produto).
- **Custo após abort:** o uso não vem no stream abortado, e a consolidação em
  `/generation` leva alguns segundos. O comportamento precisa ser validado
  com teste de integração na issue de cobrança antes de liberar o chat.
- **Custo por usuário:** limitado pela franquia em pontos e pelo `max_tokens`
  do plano; o fator pontos/USD versionado permite ajustar margem sem migrar
  dados.
- **Custo de infraestrutura do Free:** fixo de ~US$ 3–5/mês; o limite de 100
  e-mails/dia do Resend Free trava cadastros acima disso (upgrade a US$ 20/mês).
- **Saldo da OpenRouter zerado:** derruba todos os usuários; alerta e recarga
  automática ficam para o bloco 8.

## Fontes

- Neon, preços: https://neon.com/pricing e
  https://neon.com/faqs/managed-postgres-databases-free-tier
- Fly.io, preços: https://fly.io/pricing e https://fly.io/docs/about/pricing/
- Resend, preços: https://resend.com/pricing e
  https://resend.com/docs/knowledge-base/what-is-resend-pricing
- OpenRouter, limites: https://openrouter.ai/docs/api/reference/limits.md
- OpenRouter, taxas: https://openrouter.ai/docs/faq
- OpenRouter, streaming e cancelamento:
  https://openrouter.ai/docs/api/reference/streaming

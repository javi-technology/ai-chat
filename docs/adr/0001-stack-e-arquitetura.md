# ADR 0001: Stack e arquitetura inicial

- **Status:** aceito em 2026-12-02 (PR #13)
- **Data:** 2026-12-02
- **Issue:** #1
- **Atualização pós-spike #3:** 2026-12-02 (issue #7); ver
  [seção própria](#atualização-pós-spike-3-2026-12-02)
- **Atualização da região do banco:** 2026-12-03 (issue #29); ver
  [seção própria](#atualização-região-do-banco-29)
- **Atualização do projeto Firebase:** 2026-12-03; ver
  [seção própria](#atualização-projeto-firebase-próprio-aichat-a7bbe)
- **Atualização da região das Functions:** 2026-12-03 (issue #41); ver
  [seção própria](#atualização-região-das-functions-41)
- **Atualização da periodicidade das rodadas agendadas:** 2026-12-14 (issue
  #87); ver [seção própria](#atualização-periodicidade-das-rodadas-agendadas-87)

## Contexto

O repositório só tem `docs/`. A stack escolhida aqui vale para todas as
issues seguintes. O bloco 1 de `docs/regras-de-negocio-chat-ia.md` já está
decidido e define requisitos técnicos:

- pontos internos ancorados no custo real devolvido pela OpenRouter
  (`usage: {include: true}`), guardado como inteiro em micro-USD
  (_atualização pós-spike #3: nano-USD, e `usage` vem no último chunk sem
  depender desse parâmetro_);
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
geração de imagem. Exceção decidida na #83: anexo de imagem no chat, guardado
em `conversations/{id}/attachments` no Firestore (sem Cloud Storage), com as
regras no bloco 7. Pagamento (bloco 5) também não entra no baseline, mas a
arquitetura precisa ter onde encaixá-lo.

Restrições do dono: tudo em pt-BR, TDD no código, segredos só em variáveis de
ambiente ou cofre, issues no repositório sem board.

### Estado atual do projeto Firebase `javitech-8797d`

Levantado com a Firebase CLI em 2026-12-02. O projeto é **compartilhado** com
outros apps do dono:

- Firestore: bancos `(default)`, `casamentoplanejamentojavidb` e
  `musicdownloaderdb`, todos em `nam5` (multirregião EUA);
- Functions: uma função `api` (v2, HTTPS, `us-central1`, Node 22);
- Hosting: sites `javitech-8797d` e `casamentoplanejamentojavi`;
- local padrão de recursos do projeto: `us-central`.

Isso pesa em três decisões abaixo: banco nomeado próprio, `codebase` separado
nas Functions e site de Hosting próprio.

## Decisão do dono (registrada, não reaberta)

- **Frontend:** Angular (versão estável mais recente) + Tailwind CSS, no
  Firebase Hosting.
- **Backend:** TypeScript em Cloud Functions for Firebase, 2ª geração.
- **Banco:** Firestore.
- **Autenticação:** Firebase Auth (escolha do dono), com e-mail verificado.
- **Plataforma:** recursos da GCP/Firebase, no projeto `javitech-8797d`.

Consequências da escolha do Firebase Auth:

- o usuário vive no Firebase Auth do projeto `javitech-8797d`; o ai-chat não
  guarda senha nem gerencia sessão própria;
- o servidor valida o ID token em toda chamada à API com o Admin SDK
  (`admin.auth().verifyIdToken()`) e exige `email_verified == true`;
- o usuário é espelhado em `users/{uid}` no Firestore do ai-chat, criado no
  primeiro acesso; só é usuário do ai-chat quem tem esse documento;
- o projeto GCP/Firebase `javitech-8797d` é dependência do ai-chat: Auth,
  Firestore, Functions e Hosting estão nele.

## Opções consideradas (dentro da stack decidida)

### Transporte do streaming

| Opção | Prós | Contras |
|---|---|---|
| **A. SSE sobre `POST` numa função HTTP (`onRequest`), chamada pela URL da própria função** | Mesmo formato que a OpenRouter devolve; o Cloud Run (base das Functions 2ª geração) suporta resposta em streaming; `req.on('close')` detecta desconexão; controle total de cabeçalhos e eventos | Precisa de CORS (origem diferente do Hosting) e de validar o ID token à mão |
| B. A mesma função via rewrite do Firebase Hosting (mesma origem) | Sem CORS | O CDN do Hosting **bufferiza** a resposta inteira: os eventos chegam todos no fim. Relatado pela equipe do Firebase e por desenvolvedores (fontes abaixo); além disso o rewrite tem limite de 60 s, curto para modelos de raciocínio |
| C. Função callable com streaming (`onCall` + `response.sendChunk`, cliente `httpsCallable(...).stream()`) | Autenticação e App Check automáticos | Mesmo problema do Hosting se passar por rewrite; a documentação não descreve cancelamento pelo cliente nem como o servidor percebe a desconexão, que é o que a cobrança precisa |
| D. WebSocket | Bidirecional | Nada no MVP precisa de canal bidirecional; mais protocolo para manter; mesmo limite de duração de requisição do Cloud Run |

### Onde fica o banco do ai-chat

| Opção | Prós | Contras |
|---|---|---|
| **A. Banco Firestore nomeado `aichatdb` em `nam5` (multirregião EUA)** | Isolado dos outros apps (rules, índices, backup e custo separados); é o banco que já existe no projeto | Banco nomeado **não tem cota gratuita** (cobra desde a primeira operação). No volume do MVP isso dá centavos (ver custo). Fica longe das Functions em São Paulo: cada transação de saldo cruza para os EUA (ver [atualização da região do banco](#atualização-região-do-banco-29)) |
| B. Banco nomeado `aichatdb` em `southamerica-east1` (São Paulo) | Mesma região das Functions, então cada transação de saldo não cruza para os EUA | Era a escolha original deste ADR; o banco já foi criado em `nam5` e a região não muda depois de criado. Exigiria apagar e recriar o banco; descartado pelo dono (#29) |
| C. Banco `(default)` em `nam5` | Cota gratuita diária (50 mil leituras, 20 mil escritas) | Compartilhado com outros apps (rules num arquivo só); local `nam5` não muda; cada transação de saldo vinda de São Paulo soma ida e volta aos EUA, várias vezes por mensagem |

## Decisão técnica

### Componentes

- **`web/`**: Angular + Tailwind CSS (v4, via `@tailwindcss/postcss`), SPA
  estática no Firebase Hosting no **site próprio `ai-chat-javi`** do projeto
  (decidido pelo dono; URL padrão `https://ai-chat-javi.web.app`). Usa o SDK web
  do Firebase para Auth e para **leitura** do Firestore (lista de conversas e
  mensagens em tempo real, saldo). O cliente **nunca escreve** no Firestore.
- **`functions/`**: TypeScript, Cloud Functions for Firebase 2ª geração,
  região `us-central1` (desde a #41; antes `southamerica-east1`), Node 22, `codebase: "ai-chat"` no
  `firebase.json`. O `codebase` próprio impede que um `firebase deploy` deste
  repositório tente apagar a função `api` que já existe no projeto. Funções:
  - `chatApi` (`onRequest`, app Express): envio de mensagem com SSE, renomear e
    apagar conversa, catálogo de modelos com custo indicativo;
  - `reconcileReservations` (`onSchedule`, a cada minuto; diária desde a
    #87);
  - `sincronizarModelos` (`onSchedule`, diário);
  - `conferirLedger` (`onSchedule`, diário).
- **Contrato:** schemas `zod` em `shared/`, usados pelo `web` e embutidos no
  bundle das Functions (`tsup`/`esbuild`), porque o deploy das Functions só
  envia a pasta `functions/` e não resolve pacotes locais do workspace.
- **Firestore:** banco padrão `(default)` do projeto `aichat-a7bbe`, `nam5`
  (multirregião EUA).
- **OpenRouter:** chamada HTTP direta à API compatível com OpenAI
  (`/api/v1/chat/completions` com `stream: true` e `usage: {include: true}`),
  parser `eventsource-parser`. Sem SDK.
- **Log:** `logger` do `firebase-functions` (JSON estruturado no Cloud
  Logging), com nome de evento e campos; nunca corpo de mensagem nem token.

### Diagrama de componentes

```mermaid
flowchart LR
  U[Navegador<br/>Angular + Tailwind] -- "estático" --> H[Firebase Hosting<br/>site ai-chat-javi]
  U -- "login, verificação de e-mail" --> AUTH[Firebase Auth<br/>projeto aichat-a7bbe]
  U -- "leitura em tempo real<br/>(rules: só o dono, sem escrita)" --> FS
  U -- "POST + SSE direto na URL da função<br/>Authorization: Bearer ID token<br/>CORS só das origens do Hosting" --> API

  subgraph GCP["us-central1"]
    API["chatApi<br/>Functions 2ª geração (Cloud Run)"]
    SCH["onSchedule<br/>reconcileReservations, sincronizarModelos, conferirLedger"]
  end

  subgraph US["nam5 (multirregião EUA)"]
    FS[("Firestore padrão '(default)'<br/>users, wallets, reservations,<br/>users/{uid}/ledger, conversations, models")]
  end

  SM[Secret Manager<br/>OPENROUTER_API_KEY] -. defineSecret .-> API
  SM -. defineSecret .-> SCH
  API -- "Admin SDK, runTransaction" --> FS
  SCH --> FS
  API -- "stream chat/completions" --> OR[OpenRouter]
  SCH -- "GET /generation, GET /models" --> OR
  PG[Gateway de pagamento<br/>bloco 5, fora do MVP] -. "webhook idempotente → lançamento 'recarga'" .-> API
```

### Modelo de dados do dinheiro

Todos no banco padrão `(default)`; escritos **só pelo Admin SDK** nas Functions.

- **`wallets/{uid}`**: `balancePoints` e `heldPoints` (inteiros, menor unidade
  de ponto), `updatedAt`. É a materialização do saldo e o **documento de
  serialização** do usuário.
- **`users/{uid}/ledger/{requestId}_{type}`** (só inserção): `type`
  (`allowance` | `top_up` | `usage` | `refund`), `amountPoints` (inteiro
  com sinal), `costNanoUsd` (inteiro, nano-USD; _atualização pós-spike #3_,
  antes `costMicroUsd`), `conversionRateId`, `requestId`, `model` (o modelo
  **efetivamente servido**, do campo `model` do stream, não o pedido),
  `tokensIn`, `tokensOut`, `planId` (plano do usuário na operação, só em
  `usage` e `refund`, copiado da reserva; ausente ou `null` é "sem dado",
  nunca Free suposto, #130), `createdAt`. O id determinístico garante
  idempotência: o mesmo acerto não entra duas vezes. Ficar sob `users/{uid}`
  evita colisão de `requestId` entre usuários; auditoria geral usa
  `collectionGroup('ledger')`.
- **`reservations/{uid}_{requestId}`**: `heldPoints`, `status` (`open` |
  `settled` | `pending_cost` | `released`), `generationId` da OpenRouter,
  `expiresAt`, `attempts`, `planId` (#130). Reserva não é lançamento: é bloqueio temporário de
  saldo; o ledger só recebe o consumo real.
- **`conversionRates/{id}`**: fator pontos/USD versionado (revisão mensal do
  bloco 1); cada lançamento aponta para o fator usado.

**Imutabilidade do ledger:**

- Security rules: `allow read: if request.auth.uid == uid;` e
  `allow write: if false;` em `users/{uid}/ledger`, `wallets`,
  `reservations` e `conversionRates`. O cliente não cria, altera nem apaga.
- O Admin SDK ignora as rules, então no backend a garantia é de código: o
  módulo `billing` é o único que escreve nessas coleções e só usa `create()`
  no ledger (falha com `ALREADY_EXISTS` se o id já existir). Teste automatizado
  cobre que nenhum caminho faz `update`/`set`/`delete` em lançamento.
- Correção é lançamento de `refund`, nunca edição.
- `conferirLedger` compara `wallets.balancePoints` com a agregação
  `sum(amountPoints)` do ledger de cada usuário e registra aviso de
  divergência. Backup com exportação agendada ou PITR do Firestore.

Essa garantia é mais fraca que um trigger de banco relacional (uma conta de
serviço com papel de escrita consegue alterar um lançamento). É aceitável no
MVP com o acesso ao projeto restrito ao dono e a conferência diária.

### Serialização de saldo e cota

Toda mutação de dinheiro acontece em `db.runTransaction()` do Admin SDK que
começa lendo `wallets/{uid}`. No SDK de servidor as transações usam
**concorrência pessimista**: o documento lido fica travado até o commit, e
uma segunda transação do mesmo usuário espera (ou é repetida pelo SDK) e
enxerga o resultado da primeira. Usuários diferentes não disputam entre si.

- **Reserva** (na transação): lê carteira, franquia do dia e reserva com o
  mesmo `requestId`. Se a reserva já existe, recusa o reenvio com `409`, sem
  bloquear saldo: `REQUEST_IN_PROGRESS` se ela está `open` dentro do prazo e
  `REQUEST_ALREADY_PROCESSED` se está `open` com `expiresAt` vencido ou nos
  demais status (decisões da #7 e da #28: nenhum reenvio chama o modelo de
  novo; para tentar outra vez, o cliente gera outro `requestId`). Se `balancePoints - heldPoints < worstCase`, responde `402`
  com `code: 'INSUFFICIENT_BALANCE'` e as alternativas (modelo mais barato,
  recarga), sem chamar a OpenRouter. Senão, incrementa `heldPoints` e cria a
  reserva com `expiresAt`.
- **Pior caso:** tokens de entrada estimados + `max_tokens` do plano, vezes o
  preço do modelo em `models/{id}`; o teto por mensagem do plano limita esse
  valor (acima dele, oferece modelo mais barato). _Atualização pós-spike #3:_
  o `max_tokens` inclui os tokens de raciocínio, e com fallback (`models`) o
  preço é o do modelo mais caro da lista.
- **Acerto** (na transação): cria o lançamento `usage` com o custo real
  (`create()` no id `${requestId}_usage`), diminui `balancePoints` pelo real
  e `heldPoints` pela reserva, marca a reserva `settled`. Se o custo real
  passar da reserva, cobra o real e registra aviso; o saldo pode ficar
  levemente negativo e a próxima reserva falha.
- **Cota diária do Free:** franquia em pontos, não contador de mensagens. Na
  transação de reserva, se não existe `users/{uid}/ledger/allowance-AAAA-MM-DD_allowance`
  (data em `America/Sao_Paulo`), cria o lançamento e soma na carteira. Como a
  carteira está travada, duas requisições simultâneas não criam duas
  franquias, e o id determinístico impede duplicata mesmo se algo escapar.
  Sem cron de cota. A regra da sobra do dia anterior (expira ou acumula)
  depende do bloco 2; a estrutura atende os dois casos.

**Limite real e por que basta no MVP:** a documentação do Firestore não fixa
uma taxa máxima por documento ("depende da carga") e recomenda reduzir a taxa
de escrita em documentos individuais; o número usado na prática é ~1 escrita
sustentada por segundo por documento. Cada mensagem escreve a carteira duas
vezes (reserva e acerto), e um usuário humano manda poucas mensagens por
minuto, então a carga por documento fica uma ou duas ordens de grandeza
abaixo do limite. Picos curtos (várias abas) apenas esperam o lock. Para
fechar a porta a automação, a API limita **2 streams simultâneos por usuário**
(contador na própria carteira, na mesma transação); o rate limit completo é
do bloco 6. Se um dia houver carteira compartilhada (conta de equipe), aí
sim será preciso fragmentar o saldo.

### Streaming, cancelamento, desconexão e cobrança

Rota `POST /conversas/:id/mensagens` da `chatApi`, chamada **direto na URL da
função** (`https://chatapi-<hash>-rj.a.run.app/...`), não pelo Hosting:

1. CORS só para as origens do site `ai-chat-javi` do Hosting. Valida
   `Authorization: Bearer <ID token>` com `admin.auth().verifyIdToken()` e
   exige `email_verified == true` (senão `403`, `code: 'EMAIL_NOT_VERIFIED'`; _atualização da #8_, antes `EMAIL_NAO_VERIFICADO`).
2. Valida plano, modelo e `max_tokens`; faz a reserva (transação acima) e
   grava a mensagem do usuário.
3. Abre o stream na OpenRouter com um `AbortController` ligado a
   `req.on('close')`.
4. Repassa os deltas como eventos SSE (`delta`, `done`, `error`) com
   `Content-Type: text/event-stream`, `Cache-Control: no-cache` e `flush` a
   cada chunk; acumula o texto. Comentário SSE a cada 15 s durante silêncio
   (raciocínio longo).
5. Fim normal: grava a mensagem do assistente (`completa`) e acerta com o
   `usage` do último chunk, antes de encerrar a resposta.

**Cancelamento e desconexão:** o botão "parar" aborta o `fetch` no navegador;
fechar a aba ou perder a rede tem o mesmo efeito. O servidor percebe o
`close`, aborta a chamada à OpenRouter, grava o texto parcial como
`interrompida` e marca a reserva `pending_cost` com o `generationId` (vem
no primeiro chunk). Não acerta ali: depois que a requisição termina, o Cloud
Run pode estrangular a CPU da instância, então trabalho em segundo plano não
é confiável. O acerto fica para a reconciliação.

**Reconciliação das reservas pendentes** (`reconcileReservations`, a cada
minuto; diária desde a [#87](#atualização-periodicidade-das-rodadas-agendadas-87)): busca reservas `pending_cost` e `open` com `expiresAt` vencido
(índice composto `status` + `expiresAt`), consulta
`GET /api/v1/generation?id=...` e acerta pelo custo real. A OpenRouter leva
alguns segundos para consolidar o custo; sem dado, incrementa `attempts` e
tenta no próximo ciclo. Reserva sem `generationId` (a chamada à OpenRouter
nem começou) é liberada. Depois de N tentativas sem custo, registra alerta e
mantém o saldo bloqueado. **Ausência de custo nunca vira cobrança zero.** Na
prática o saldo reservado fica preso por um a dois minutos após um
cancelamento; aceitável no MVP. Se incomodar, a evolução é uma fila de tarefas
(`onTaskDispatched`) com atraso de segundos.

**Reconexão:** sem retomada de stream no MVP. Como a desconexão aborta a
geração, ao voltar o cliente vê (pelo listener do Firestore) a resposta
parcial marcada como interrompida, com opção de "regenerar".

**Queda da instância no meio:** a reserva fica `open` até `expiresAt` e a
reconciliação resolve.

**Validar na implementação** (teste de integração na issue do chat): que o
`close` do cliente chega ao container pelo front-end do Cloud Run e que o
streaming flui sem buffer na URL direta em produção. Se o `close` não chegar,
o custo continua limitado pela reserva, e a geração termina sozinha em
`max_tokens`.

### Timeout, concorrência e cold start

- **Timeout da `chatApi`:** `timeoutSeconds: 900` (15 min). O máximo de função
  HTTP 2ª geração é 3.600 s; 15 min cobre raciocínio longo com folga e limita
  conexão esquecida. `expiresAt` da reserva = timeout + margem.
- **Concorrência:** `concurrency: 80`, `cpu: 1`, `memory: "512MiB"`. Stream é
  espera de rede, então uma instância atende dezenas de conversas.
- **Cold start:** instância nova de Node com `firebase-admin` leva da ordem de
  1 a 3 s (estimativa; medir). Isso soma ao primeiro token só quando não há
  instância quente.
- **`minInstances`:** começa em **0**. Uma instância mínima sempre quente
  custa ~US$ 10–15/mês (estimativa: tarifa de instância ociosa do Cloud Run
  para 1 vCPU e 512 MiB, com o acréscimo de preço da região de São Paulo;
  confirmar na calculadora). Pagar por ela fica para depois (ver
  "Decididas mais tarde").

### Segredos

- `OPENROUTER_API_KEY` no Secret Manager, declarada com
  `defineSecret('OPENROUTER_API_KEY')` e ligada só às funções que a usam
  (`secrets: [openrouterKey]`). Criação com
  `firebase functions:secrets:set OPENROUTER_API_KEY`.
- Nada de chave em arquivo. Configuração não secreta (região, origens de CORS)
  via `defineString`/`.env` de parâmetros do Firebase, sem segredo.
- No emulador, o segredo vem de `functions/.secret.local` (no `.gitignore`).

### E-mail de verificação

O Firebase Auth envia o e-mail de verificação sozinho
(`sendEmailVerification`); **Resend sai**. No Blaze, o limite é 100 mil
e-mails de verificação por dia (1 mil no Spark).

Ponto de atenção do projeto compartilhado: o **template e o remetente do
e-mail são do projeto**, não do app. O e-mail de verificação do ai-chat terá o
mesmo nome e remetente que os outros apps do `javitech-8797d`, e uma conta
criada em outro app do projeto também consegue entrar no ai-chat. No MVP isso
é aceitável: o ai-chat cria o próprio perfil (`users/{uid}`) no primeiro
acesso e só considera usuário quem tem esse perfil. Aceitar o template único
do projeto (recomendado no MVP) ou enviar e-mail próprio do ai-chat (link
gerado por `generateEmailVerificationLink` no Admin SDK e enviado por um
serviço como o Resend) fica para depois (ver "Decididas mais tarde").

### Sessões (#8)

- A API valida todo ID token com checagem de revogação
  (`verifyIdToken(token, true)`): sessão revogada no Auth responde
  `401 UNAUTHENTICATED` em qualquer rota, não só em `/me`. O custo é uma
  leitura do usuário no Auth por requisição; se medir que pesa, o mínimo é
  manter a checagem em `/me` e registrar a escolha aqui.
- A exclusão de conta **não** revoga as sessões (`revokeRefreshTokens`),
  porque isso desconectaria a pessoa de todos os apps do Auth compartilhado.
  O web do ai-chat faz só o `signOut` local.

### Limites dos fluxos do Auth (#8)

- Recuperação de senha e reenvio da verificação passam pela `chatApi`, com
  limite por IP e por HMAC do e-mail. A `chatApi` chama
  `accounts:sendOobCode` do Identity Toolkit com o OAuth da conta de serviço
  de runtime (sem apiKey), e o Firebase envia o e-mail com o template do
  projeto. A conta de serviço precisa da permissão do Identity Toolkit (o
  papel Editor padrão cobre); sem ela a rota responde
  `503 EMAIL_SERVICE_UNAVAILABLE`, e isso se confere no primeiro deploy.
- O login fica direto no Firebase, só com a proteção dele. O custom token
  exigiria liberar a assinatura via IAM no projeto compartilhado, e o IP único
  das Functions faria a proteção por IP do Firebase tratar todos os usuários
  como um só.
- Limitação: a apiKey do web é pública, e quem chamar o Firebase direto pula o
  nosso limite (vale a proteção do Firebase). Fechar isso exigiria blocking
  functions do Identity Platform no Auth compartilhado, fora do escopo.

### Ambiente local

Firebase Emulator Suite (`firebase emulators:start`) com Auth, Firestore,
Functions e Hosting:

- o Auth emulator mostra o link de verificação no log, sem enviar e-mail;
- testes das **security rules** com `@firebase/rules-unit-testing` no
  emulador do Firestore (cliente não escreve em nenhuma coleção; só lê o que
  é seu);
- testes das Functions com Vitest rodando sob `firebase emulators:exec`
  (transações reais de reserva e acerto, concorrência com requisições
  paralelas); a OpenRouter é simulada por um servidor HTTP local de teste
  nos testes automatizados;
- testes do Angular com Vitest + jsdom; só os de layout (`*.layout.spec.ts`,
  #95) rodam em Chromium headless;
- Java (exigido pelo emulador do Firestore) e Firebase CLI são os únicos
  pré-requisitos além do Node.

### Deploy

- Plano **Blaze** (obrigatório: Functions 2ª geração e chamadas de rede para
  fora do Google, como a OpenRouter, só funcionam no Blaze). Orçamento com
  alerta no Cloud Billing.
- Região `us-central1` para Functions (suporta 1ª e 2ª geração, segundo a
  página de locais do Firebase), perto do banco em `nam5`; era
  `southamerica-east1` até a
  [atualização da região das Functions](#atualização-região-das-functions-41). O banco padrão `(default)` do `aichat-a7bbe` fica em
  `nam5` (multirregião EUA), onde foi criado; o local do banco não muda depois de
  criado (ver [atualização da região do banco](#atualização-região-do-banco-29)).
- `firebase deploy --only hosting:ai-chat-javi,functions:ai-chat,firestore`
  pelo GitHub Actions em merge na `main`, com conta de serviço de deploy (sem
  chave no repositório; Workload Identity Federation).
  **Na prática (#48):** o deploy de lançamento é manual
  (`workflow_dispatch` com aprovação no environment `production`), com a chave
  da conta de serviço na secret `FIREBASE_AICHAT_SA_KEY` (nunca no
  repositório) e alvos `firestore:rules,firestore:indexes`, `functions:ai-chat`
  e `hosting:ai-chat-javi`, nessa ordem. **Desde a #66** o deploy é o job
  final do workflow CI/CD (`ci-cd.yml`) em push na `main`, depois da CI verde, e continua
  esperando a aprovação no environment `production`; publica só o commit
  validado na execução (ver README, seções CI/CD e Deploy). Workload Identity
  Federation continua como evolução.
- CI: lint, testes com emuladores e build.

### Custo estimado (plano Free, MVP)

Preços consultados em dez/2026; confirmar nas páginas oficiais. Cenário:
1.000 mensagens/dia (~30 mil/mês), ~10 escritas e ~40 leituras de Firestore
por mensagem, stream médio de 20 s.

| Item | Base | Custo/mês |
|---|---|---|
| Firebase Hosting | 10 GB armazenados e 360 MB/dia de transferência grátis | US$ 0 |
| Firebase Auth (e-mail/senha) | sem custo por usuário nesse método | US$ 0 |
| Firestore, banco nomeado (sem cota grátis) | US$ 0,18/100 mil escritas, US$ 0,06/100 mil leituras (`nam5`, Standard edition; [preços do Firestore](https://cloud.google.com/firestore/pricing), consultado em 2026-12-03) | 300 mil escritas ≈ US$ 0,54 + 1,2 milhão de leituras ≈ US$ 0,72 ≈ **US$ 1,26** |
| Functions/Cloud Run, `minInstances: 0` | grátis até 180 mil vCPU-s, 360 mil GiB-s e 2 M requisições/mês | US$ 0 a ~US$ 15 (no pior caso, sem sobreposição de streams, ~600 mil vCPU-s/mês) |
| Functions agendadas | 3 jobs do Cloud Scheduler grátis por conta | US$ 0 (o projeto pode já usar jobs; extras a US$ 0,10/job/mês) |
| Secret Manager | 6 versões ativas e 10 mil acessos grátis | US$ 0 |
| `minInstances: 1` (opcional, pendente) | instância ociosa | +~US$ 10–15 |
| **Total de infraestrutura** | | **~US$ 1,26–16,26/mês**, sem `minInstances` |

Inferência domina o custo. Exemplo ilustrativo (não é preço de catálogo):
modelo barato a US$ 0,10/M tokens de entrada e US$ 0,40/M de saída; mensagem
com 2.000 tokens de entrada e 500 de saída custa ~US$ 0,0004; um usuário Free
com 30 mensagens/dia custa ~US$ 0,36/mês de modelo, mais 5,5% da OpenRouter.
O teto por usuário é a franquia diária em pontos, que o bloco 2 vai fixar.

## Comparação com a stack que o dono já usa

| Peça | `dindin` (Angular + Express/Firebase) | `secretaria-monorepo` (Angular + Azure Functions + SQL Server) | ai-chat |
|---|---|---|---|
| Front | Angular | Angular | **Reusa** Angular; acrescenta Tailwind |
| Back | Express sobre Firebase | Azure Functions | **Mesma família do `dindin`**: Express dentro de `onRequest` 2ª geração |
| Banco | Firestore | SQL Server | **Firestore**, mas em banco nomeado próprio e com transações no Admin SDK para dinheiro |
| Auth | Firebase Auth | — | **Reusa** Firebase Auth, agora exigindo e-mail verificado no backend |
| Hospedagem | Firebase/GCP | Azure | **Firebase Hosting + Functions**, no mesmo projeto `javitech-8797d` |

**O que se reaproveita do `dindin`** (a conferir no repositório dele na
implementação): estrutura do `firebase.json` (inclusive a seção de
emuladores), padrão de Express em `onRequest`, inicialização do Firebase no
Angular, guarda de rota por usuário logado, testes de rules com emulador e o
pipeline de deploy.

**O que é diferente:**

- streaming SSE na URL direta da função (não pelo Hosting), com CORS;
- dinheiro: ledger só de inserção, carteira e reservas em `runTransaction`,
  idempotência por id determinístico e reconciliação agendada;
- Functions em `southamerica-east1` e banco nomeado próprio (em `nam5`), em
  vez do `(default)`;
- `codebase` próprio nas Functions para conviver com a função `api` que já
  está no projeto;
- segredos com `defineSecret` (Secret Manager).

## Decididas mais tarde

Seguem em aberto e **não bloqueiam a issue #2**:

1. **Custo de cancelamento:** alguns provedores não interrompem a geração ao
   abortar o stream e a OpenRouter cobra a resposta inteira. Repassar o custo
   real ao usuário (com aviso na interface) ou absorver a diferença.
2. **`minInstances` pago:** ~US$ 10–15/mês por uma instância sempre quente
   (sem cold start no primeiro token). Até decidir, fica em 0.
3. **Plano Blaze e orçamento:** confirmar que o `javitech-8797d` está (ou
   pode ficar) no Blaze e qual valor de alerta de orçamento usar.
4. **Domínio próprio:** domínio próprio no site do Hosting (registro
   ~US$ 10–15/ano; conexão no Hosting é grátis) ou o `*.web.app`. A API
   continua na URL `*.run.app` em qualquer caso (domínio próprio na API
   exigiria load balancer, ~US$ 18/mês).
5. **Template do e-mail de verificação:** aceitar o template e o remetente
   únicos do projeto compartilhado `javitech-8797d` (recomendado no MVP) ou
   enviar e-mail próprio do ai-chat.

Decidido depois da revisão: o site do Hosting se chama `ai-chat`. O id de
site é único entre todos os projetos Firebase; em 2026-12-02
`https://ai-chat.web.app` respondia "Site Not Found", mas a disponibilidade
só se confirma ao criar o site (`firebase hosting:sites:create ai-chat`).

## Consequências

- Tudo na família Firebase que o dono já opera; um projeto, um faturamento.
- Autenticação depende do Firebase Auth do `javitech-8797d`: identidade no
  Auth, validação do ID token (`verifyIdToken` + e-mail verificado) no
  servidor e perfil espelhado em `users/{uid}`.
- Corrida de saldo e cota resolvida por transação no documento da carteira
  de cada usuário, sem Redis nem fila. O custo é que toda mutação de dinheiro
  precisa passar pelo módulo `billing`; escrita em `wallets`, `reservations`
  ou ledger fora dele é bug.
- Firestore indisponível = chat indisponível: sem reserva não há chamada à
  OpenRouter (falha fechada, de propósito).
- O streaming não passa pelo Hosting: a API tem origem própria, CORS e token
  no cabeçalho.
- Saldo de um cancelamento fica bloqueado por um a dois minutos até a
  reconciliação (até um dia desde a #87).
- Imutabilidade do ledger depende de rules (cliente) e de disciplina de
  código (backend), com conferência diária.
- Projeto compartilhado: usuários do Auth, template de e-mail, cota do Cloud
  Scheduler e faturamento são comuns aos outros apps.
- Pagamento (bloco 5) entra como webhook na `chatApi`, idempotente pelo id do
  evento do gateway (id determinístico do lançamento `top_up`).
- Banco em `nam5` e Functions em `southamerica-east1`: cada transação de saldo
  (reserva, acerto, estorno, reconciliação) cruza para os EUA e volta (ver
  [atualização da região do banco](#atualização-região-do-banco-29)).

## Riscos

- **Latência:** cold start de 1–3 s com `minInstances: 0`; a OpenRouter roteia
  para provedores fora do Brasil, então o primeiro token depende mais do
  modelo do que da nossa infraestrutura.
- **Buffer no caminho do stream:** se algum proxy bufferizar a resposta, o
  usuário vê a resposta toda de uma vez. Mitigação: URL direta da função,
  `flush` por chunk e teste em produção antes de liberar.
- **Indisponibilidade de modelo:** erro antes do primeiro token libera a
  reserva e devolve `code: 'MODEL_UNAVAILABLE'` com sugestão de outro modelo
  da mesma faixa. Desde a #131, antes disso a OpenRouter tenta até 2 modelos
  reserva (`models`).
- **Cancelamento na OpenRouter:** nem todo provedor para de gerar ao abortar;
  nesses a OpenRouter cobra a resposta inteira (item 1 de "Decididas mais
  tarde").
- **Custo após abort:** o uso não vem no stream abortado e `/generation` leva
  alguns segundos; o comportamento precisa de teste de integração antes de
  liberar o chat.
- **Contenção no Firestore:** limite por documento não é publicado como número
  fixo; mitigado por carteira por usuário e limite de streams simultâneos.
- **Custo por usuário:** limitado pela franquia em pontos e pelo `max_tokens`
  do plano; o fator pontos/USD versionado ajusta margem sem migrar dados.
- **Custo de infraestrutura do Free:** ~US$ 1,26–16,26/mês no cenário acima;
  cresce com o tempo de stream (CPU das Functions), não com o número de
  usuários cadastrados.
- **Saldo da OpenRouter zerado:** derruba todos os usuários; alerta e recarga
  automática ficam para o bloco 8.

## Atualização pós-spike #3 (2026-12-02)

Decisões do dono a partir das medições do
[spike da OpenRouter](../spikes/openrouter.md) (issue #3), registradas na
issue #7 e no bloco 1 de `docs/regras-de-negocio-chat-ia.md`. Complementam o
desenho acima; o resto do ADR continua valendo.

- **Unidade do custo: nano-USD (1e-9 USD).** Uma mensagem curta no Básico
  custa ~0,55 µUSD, e inteiros em micro-USD distorceriam o custo do Free pelo
  arredondamento. Os campos em micro-USD passam a nano-USD (`costMicroUsd` →
  `costNanoUsd` no ledger; o mesmo vale para preço e custo em `models/{id}` e
  na reserva). Inteiros em nano-USD cabem com folga no
  `Number.MAX_SAFE_INTEGER` do JS (~9 × 10¹⁵, ≈ US$ 9 milhões por valor) e no
  inteiro de 64 bits do Firestore (~9,2 × 10¹⁸, ≈ US$ 9,2 bilhões). O fator
  pontos/USD continua versionado em `conversionRates`.
- **Fonte do custo.** Fim normal: `usage.cost` do último chunk do stream, que
  vem sempre (o parâmetro `usage: {include: true}` está obsoleto). Abort,
  desconexão ou stream sem `usage`: `total_cost` do `GET /api/v1/generation`,
  que responde `404` por ~8 s e às vezes por mais de 30 s. A
  `reconcileReservations` trata `404` como "ainda sem dado", e `expiresAt` e o
  limite de `attempts` cobrem alguns minutos.
- **Reserva.** O pior caso cobre `max_tokens` **incluindo tokens de
  raciocínio** e, quando a chamada leva fallback em `models`, usa o preço do
  modelo **mais caro** da lista (aplicando `overrides` de preço quando a
  entrada passa do limiar do modelo). O lançamento grava o modelo
  efetivamente servido (campo `model` do stream).
- **Abort e provedores.** Cobra-se o que o provedor gerou, não o que o
  usuário viu. Nos modelos caros, a chamada prefere provedores que cancelam a
  geração no abort, via `provider.order`/`provider.ignore`. Quando não der, a
  regra continua "cobra o custo real".
- **Resposta vazia.** Se o raciocínio consumir todo o `max_tokens` e nenhum
  texto for entregue, o acerto estorna o consumo integralmente (lançamento
  `refund` ao lado do `usage`, no mesmo fluxo idempotente por
  `requestId`): o usuário não paga.
- **Catálogo.** Modelos de raciocínio só em Avançado e Premium; a
  `sincronizarModelos` não os coloca em Básico, Padrão nem no Free.

## Atualização da implementação do billing (#7)

O billing (`functions/src/billing/`) seguiu o desenho acima com estes nomes e
unidades, que prevalecem sobre os da seção "Modelo de dados do dinheiro":

- **Unidade de ponto:** micropontos inteiros (1 ponto = 1.000.000), conversão
  `ceil(costNanoUsd × pointsPerUsd / 1000)` (bloco 1 das regras de negócio).
- **`wallets/{uid}`:** `franchiseMicropoints`, `topupMicropoints` (bloco 2) e
  `heldMicropoints`; o saldo livre é a soma das origens menos o reservado.
- **`users/{uid}/ledger/{requestId}_{type}`:** `amountMicropoints` (com sinal)
  e a divisão por origem em `franchiseMicropoints` e `topupMicropoints`, além
  de `costNanoUsd`, `conversionRateId`, `pointsPerUsd`, `model`, `tokensIn` e
  `tokensOut`. O consumo gasta a franquia antes da recarga; o que passar das
  duas deixa a franquia negativa. O estorno devolve às mesmas origens.
- **`reservations/{uid}_{requestId}`:** guarda `uid`, `heldMicropoints`,
  `worstCaseNanoUsd`, o fator usado (o acerto converte com ele, mesmo que o
  vigente mude), `deliveredText` (para o estorno de resposta vazia no abort) e
  `attempts`.
- **Fator vigente:** `config/billing.conversionRateId` aponta para
  `conversionRates/{id}` (`pointsPerUsd`). Sem fator válido, o billing falha
  fechado com `503 CONVERSION_RATE_UNAVAILABLE`.
- **`reconcileReservations`:** depois de 10 tentativas sem custo registra o
  alerta `billing.reconciliation_without_cost` e mantém o saldo bloqueado.

## Atualização: região do banco (#29)

O banco `aichatdb` já existe no projeto `javitech-8797d` em **`nam5`**
(multirregião EUA), não em `southamerica-east1` como a decisão original deste
ADR previa. A região de um banco Firestore não muda depois de criado.

- **Decisão do dono:** manter o `aichatdb` em `nam5`. Apagar e recriar o banco
  em São Paulo foi descartado.
- **Functions:** continuam em `southamerica-east1` (`setGlobalOptions` em
  `functions/src/index.ts`); nada muda nelas.
- **Consequência:** cada transação de saldo (`reserve`, `settle`,
  `releaseReservation`, `markPendingCost`, reconciliação) sai de São Paulo,
  cruza para os EUA e volta. A latência por operação fica maior que no desenho
  original, e uma `runTransaction` com retentativa paga essa ida e volta a
  cada tentativa. No envio de mensagem isso soma ao tempo até o primeiro token
  (reserva antes da chamada à OpenRouter) e ao fim do stream (acerto), não ao
  stream em si.
- **Leitura pelo navegador:** o cliente lê o Firestore direto; para usuários no
  Brasil a leitura também vai aos EUA.
- **`firebase.json`:** `location` do banco passa a `nam5`, igual ao banco que
  existe. Nenhuma mudança no GCP nem deploy acompanha esta atualização.

## Atualização: implementação do chat (#9)

O chat seguiu o desenho acima, com estes nomes e ajustes:

- **Rotas da `chatApi`:** `GET /catalog` (faixas e custo indicativo; credita a
  franquia do período antes de a tela ler o saldo), `PATCH` e
  `DELETE /conversations/:id`, `POST /conversations/:id/messages` e
  `POST /messages` (SSE com eventos `start`, `delta`, `done` e `error`). O
  CORS libera também `PATCH`.
- **Conversa nova** (`POST /messages`): não existe `POST /conversations`. A
  conversa nasce na mesma transação que grava a primeira mensagem do usuário,
  depois do rate limit, do modelo, do contexto, da reserva e da OpenRouter
  aceitar a chamada; o id volta no evento `start`. Assim, um envio recusado
  (402, 429, 503, 422, 400) não deixa conversa vazia na lista.
- **Erro antes do stream** responde JSON com o status do erro (a reserva é
  liberada antes): moderação vira `422 CONTENT_BLOCKED`, crédito da
  OpenRouter esgotado vira `503 SERVICE_UNAVAILABLE`, e o resto, `503
  MODEL_UNAVAILABLE`. A mensagem do usuário só é gravada depois que a
  OpenRouter aceita a chamada, para a tentativa seguinte não duplicar o
  histórico.
- **Fim do stream:** com `usage`, acerto na hora; sem `usage`, erro no meio ou
  abort, a reserva fica `pending_cost` com o `generationId` (primeiro chunk)
  para a reconciliação. A resposta parcial fica gravada como `interrupted`
  (abort) ou `error`.
- **2 streams simultâneos:** contados pelas reservas `open` dentro do prazo,
  lidas na transação da reserva (sem contador novo na carteira); a terceira
  recebe `429 TOO_MANY_STREAMS`.
- **Requisição à OpenRouter:** `provider.zdr: true` e
  `data_collection: "deny"` em toda chamada (bloco 4); nas faixas caras,
  `provider.order` com os provedores que cancelam no abort. Os slugs (`openai`,
  `anthropic`, `deepinfra`, `deepseek`, `xai`, `together`) foram conferidos em
  `GET /api/v1/providers` em 2026-12-03.
- **Catálogo:** `plans/{planId}` e `models/{id}` (slug em `openrouterId`, pois
  o id do documento não aceita `/`) são criados na operação, sem seed no
  código; faltando, falha fechado com `503`.
- **Web:** lê conversas, mensagens e saldo do Firestore em tempo real (rules
  só de leitura do dono, índice `uid` + `updatedAt`); catálogo, envio,
  renomear e apagar passam pela API.

## Fontes

- Firebase, locais das Functions (São Paulo com 1ª e 2ª geração):
  https://firebase.google.com/docs/functions/locations
- Firestore, locais (`nam5` e `southamerica-east1`):
  https://firebase.google.com/docs/firestore/locations
- Firestore, preços por local (tarifa de `nam5` consultada em 2026-12-03) e
  cota gratuita só no `(default)`:
  https://cloud.google.com/firestore/pricing
- Firestore, boas práticas (taxa de escrita por documento):
  https://firebase.google.com/docs/firestore/best-practices
- Firestore, transações (servidor com controle pessimista):
  https://firebase.google.com/docs/firestore/transaction-data-contention
- Cloud Run, preços e camada gratuita: https://cloud.google.com/run/pricing
- Cloud Run, streaming de resposta HTTP/SSE:
  https://cloud.google.com/blog/products/serverless/cloud-run-now-supports-http-grpc-server-streaming
- Cloud Run, requisições longas e timeout de até 60 min:
  https://docs.cloud.google.com/run/docs/triggering/websockets e
  https://docs.cloud.google.com/functions/docs/configuring/timeout
- Firebase Hosting bufferiza respostas de rewrites (equipe do Firebase, 2022):
  https://groups.google.com/g/firebase-talk/c/OaLXVN50hfM
- Relato de SSE chegando de uma vez e timeout de 60 s no rewrite do Hosting:
  https://github.com/ArtyomTalonchick/tv-shows-explorer/issues/88 e
  https://github.com/vuejs/vuefire/discussions/1474
- Functions callable com streaming:
  https://firebase.google.com/docs/functions/callable
- Firebase Auth, limites de e-mail (verificação: 1 mil/dia no Spark,
  100 mil/dia no Blaze): https://firebase.google.com/docs/auth/limits
- OpenRouter, limites: https://openrouter.ai/docs/api/reference/limits.md
- OpenRouter, taxas: https://openrouter.ai/docs/faq
- OpenRouter, streaming e cancelamento:
  https://openrouter.ai/docs/api/reference/streaming

## Atualização: projeto Firebase próprio `aichat-a7bbe`

Em 2026-12-03 o ai-chat saiu do projeto compartilhado `javitech-8797d` (banco
nomeado `aichatdb`) para o projeto próprio `aichat-a7bbe`, no banco padrão
`(default)`, também em `nam5` (multirregião EUA). As seções anteriores
continuam como registro histórico das decisões tomadas no projeto
compartilhado; a configuração vigente está no `.firebaserc`, no `firebase.json`
e em `functions/src/firestore/db.ts`. No projeto novo, o site do Hosting se
chama `ai-chat-javi` (`https://ai-chat-javi.web.app`), no lugar do `ai-chat`
decidido antes.

## Atualização: região das Functions (#41)

Em 2026-12-03 o dono decidiu mudar a região das Functions de
`southamerica-east1` (São Paulo) para **`us-central1`** (Iowa), para aproximar a
execução do banco padrão `(default)` do `aichat-a7bbe`, que fica em `nam5`
(multirregião EUA). `nam5` é o local multirregional do banco, não um valor de
região das Functions; o destino aprovado para elas é `us-central1`.

- **Configuração:** `setGlobalOptions({ region: 'us-central1' })` em
  `functions/src/index.ts`. A URL da `chatApi` no web passa a
  `https://us-central1-aichat-a7bbe.cloudfunctions.net/chatApi`
  (`web/src/environments/environment.ts`) e, no emulador,
  `http://127.0.0.1:5001/aichat-a7bbe/us-central1/chatApi`.
- **Consequência:** as transações de saldo (`reserve`, `settle`,
  `releaseReservation`, `markPendingCost`, reconciliação) deixam de cruzar de
  São Paulo para os EUA a cada tentativa, o que resolve o custo de latência
  registrado na [atualização da região do banco](#atualização-região-do-banco-29).
  Em troca, a ida e volta entre o navegador no Brasil e a `chatApi` passa a ir
  aos EUA, uma vez por requisição (não por transação). A tarifa de
  `us-central1` é menor que a de São Paulo; a estimativa de custo e a de
  `minInstances` acima usaram a de São Paulo.
- **Histórico:** as menções a `southamerica-east1` nas seções anteriores
  ficam como registro das decisões da época.
- **Publicação:** esta atualização só prepara o código. Nenhum deploy, migração
  ou exclusão de Functions já publicadas acompanha a #41; uma função publicada
  em `southamerica-east1` continua lá até ser removida na operação.

## Atualização: periodicidade das rodadas agendadas (#87)

Em 2026-12-14 o dono decidiu reduzir a frequência das duas rodadas agendadas,
para diminuir as invocações em produção. As regras de negócio de cada rodada
(reconciliação da #79, billing e fluxo de exclusão) não mudam.

- **Configuração:** em `functions/src/index.ts`, `reconcileReservations` roda
  uma vez por dia (`0 4 * * *`, 04:00) e `completeAccountDeletions` uma vez por
  semana (`30 4 * * 0`, domingo às 04:30), ambas com
  `timeZone: 'America/Sao_Paulo'`. A madrugada de Brasília fica fora do horário
  de uso e não coincide com a `sincronizarModelos` (03:00, #86).
  `reconcileReservations` mantém `maxInstances: 1`, `concurrency: 1` e o
  segredo da OpenRouter.
- **Reconciliação diária:** reserva `pending_cost` ou `open` vencida pode
  deixar o saldo bloqueado (`heldMicropoints`) por até um dia, e o custo real
  de um cancelamento ou de uma resposta sem `usage` entra na carteira com até
  um dia de atraso. Cada rodada trata no máximo 100 reservas `pending_cost` e
  100 `open` vencidas (#79); o resto fica para o dia seguinte, então um pico
  de reservas presas pode levar vários dias para zerar. O limite
  `MAX_RECONCILIATION_ATTEMPTS = 10` não muda: 10 tentativas sem custo no
  `/generation` passam a cobrir 10 dias antes do alerta
  `billing.reconciliation_without_cost`.
- **Exclusão semanal:** quando a exclusão falha depois da transação, o
  marcador `accountDeletions/{uid}` pode ficar até uma semana antes de a
  rodada concluir a limpeza; nesse tempo o recadastro e o chat respondem
  `409 ACCOUNT_DELETION_PENDING`. Repetir a exclusão conclui na hora.
- **Histórico:** as menções a "a cada minuto" e "um a dois minutos" nas seções
  anteriores ficam como registro da decisão da época.

## Atualização: pontos acumulativos com validade, FIFO e teto (#91)

Em 2026-12-14 o dono trocou a regra da franquia dos planos pagos (item 121 da
Torre) e a Bússola fechou os casos de borda. Prevalece sobre a regra "a
franquia não acumula" do bloco 2 e sobre o "consumo gasta a franquia antes da
recarga" da seção do billing (#7). Unidade (micropontos), conversão
(`nanoUsdToMicropoints`), reserva do pior caso, `402` por saldo insuficiente,
acerto pelo custo real, idempotência e transações não mudam.

- **Planos (`PLAN_DEFINITIONS` em `@ai-chat/shared`):** Free 30 pts/dia sem
  acúmulo; Plus 5.000 pts/mês (rótulo Plus, R$ 20) e Pro 16.000 pts/mês
  (rótulo Pro, R$ 80), com validade de 3 meses por pacote e teto de 2× a
  franquia mensal. `plans/{id}` pode trazer `label`, `priceBrlCents` e
  `accumulation` (`{ validityMonths, capMultiplier }` ou `null`); ausentes,
  valem os do código. Preço e rótulo são só exibição: sem cobrança antes do
  gateway (#10) e sem regra fiscal. A franquia cobrada continua em
  `allowanceNanoUsd` pelo fator vigente.
- **Pacotes na carteira:** `wallets/{uid}.franchiseLots` guarda um pacote por
  concessão (`id` do período, `kind` `daily`/`monthly`/`legacy`, saldo
  restante, `expiresAt` e o contador `writeOffs`); `franchiseMicropoints`
  continua sendo a soma deles, então o ledger segue batendo com a carteira. O
  plano pago concede um pacote por mês (`allowance-AAAA-MM`) que vence 3
  meses depois da concessão, contados no calendário de São Paulo (mesmo dia
  e hora locais; dia inexistente vira o último do mês); o Free concede a franquia do dia
  (`allowance-AAAA-MM-DD`), que vence à meia-noite de São Paulo. O
  lançamento `allowance` do plano leva `lotId` e `lotExpiresAt`. Pacote
  fora do formato na carteira faz a leitura falhar fechado
  (`billing.wallet_invalid_lots`), sem gravar saldo truncado.
- **Teto de 2×:** o pacote novo só preenche o espaço que falta até 2× a
  franquia mensal do plano atual. Atingido o teto, o lançamento
  `allowance` do período é gravado mesmo assim, com valor 0 e sem `lotId`:
  fecha o período (um gasto mais tarde no mesmo mês, ou um downgrade, não
  libera crédito tardio) e deixa o bloqueio pelo teto auditável. O teto
  nunca corta saldo existente. Saldo de franquia negativo (custo acima da
  reserva) é perdoado na concessão seguinte, como antes.
- **Consumo:** o acerto gasta, nesta ordem, a cota do Free (só reserva de
  modelo do Free), os pacotes em FIFO (o que vence antes primeiro) e por
  último a recarga, que não expira. No Free com pacotes de um plano pago, a
  franquia do dia vence antes e por isso é gasta primeiro.
- **Vencimento (regra (a)):** pacote vencido recebe a baixa `expiration` no
  ledger (id `expiration-<pacote>-<n>_expiration`, determinístico), só no
  saldo não usado. O bloqueio das reservas abertas é atribuído aos pacotes em
  FIFO; a parte que cai no pacote vencido fica retida nele, o acerto a debita
  (a reserva feita antes do vencimento é honrada) e a sobra recebe nova baixa
  quando o bloqueio sai. A baixa nunca deixa o usuário negativo. O passe roda
  dentro da transação da concessão, da reserva, do acerto e da liberação,
  então concorrência e repetição convergem pela carteira e pelo id do
  lançamento. Sem cron de expiração.
- **Limitação registrada (revisão do PR #93, item 7):** o bloqueio é um
  único `heldMicropoints` agregado, não ligado a pacote. Com duas reservas
  abertas ao mesmo tempo, a atribuição FIFO não sabe qual reserva veio antes
  do vencimento: um pacote vencido pode reter a parte de uma reserva feita
  depois dele, e o acerto de uma reserva pode debitar o saldo retido para a
  outra. O impacto é limitado: o saldo retido nunca passa do bloqueio
  aberto, a sobra recebe a baixa quando o bloqueio sai, a soma do ledger
  continua batendo com a carteira e ninguém fica negativo pela baixa; no
  pior caso, a baixa de parte de um pacote vencido atrasa até o fim das
  reservas abertas (no máximo 2 respostas simultâneas e o timeout da
  `chatApi`). Atribuir o bloqueio por pacote exigiria guardar o pacote na
  reserva e fica para quando houver necessidade.
- **Troca de plano (regra (b)):** os pacotes concedidos mantêm a validade. O
  teto usa a franquia do plano novo e só vale a partir do próximo crédito. No
  Free, a franquia do dia entra inteira ao lado dos pacotes remanescentes.
- **Exibição (regra (c)):** `summarizeBalance` (`@ai-chat/shared`) dá o saldo
  total disponível (franquia + recarga + cota do Free − reservado − saldo de
  pacote vencido ainda sem baixa e não coberto pelo reservado) e a
  próxima expiração de pacote mensal vigente (pontos e data). O `GET /catalog`
  devolve esse resumo em `balance`; a web calcula o mesmo a partir da
  carteira em tempo real e mostra a expiração num detalhe acessível da
  pílula de saldo.
- **Carteira anterior à #91:** sem `franchiseLots`, o saldo de franquia vira
  um pacote `legacy`. Na primeira concessão ele ganha validade: no plano pago,
  a de um pacote concedido naquele instante; no Free, o fim do dia se a
  franquia do dia já foi dada, ou vence na hora (sobra de outro dia). A
  migração acontece sozinha no uso, sem script.
- **Formato estrito da carteira:** toda leitura (Functions e web) passa por
  `parseWallet` (`@ai-chat/shared`). Saldos e validades são inteiros seguros,
  sem coerção para zero, sem descarte e sem fração; recarga e reservado não
  são negativos; pacote `daily`/`monthly` exige validade e só o `legacy` fica
  sem validade e pode ficar negativo (o déficit acima da reserva vai sempre
  para ele); `writeOffs` é inteiro não negativo; id não vazio e único; campo
  desconhecido é recusado; a franquia é a soma dos pacotes. Fora do formato,
  a transação falha sem gravar, com `billing.wallet_invalid_lots` no log (só
  motivo e campo ou índice), o `GET /catalog` responde 500 sem saldo e a web
  mostra o saldo como sem dado.

## Atualização: produto javi-chat e site do Hosting (#96)

Em 2026-12-15 o nome visível do produto passou de `ai-chat` para
**`javi-chat`**, e o Hosting passou do site `ai-chat-javi` para o
**`javi-chat`** (`https://javi-chat.web.app`), no mesmo projeto `aichat-a7bbe`.
As seções anteriores ficam como registro histórico.

- **Não mudam:** repositório, projeto Firebase, `codebase: "ai-chat"`, pacotes
  `@ai-chat/*` e nomes npm. Trocar o `codebase` faria a CLI tratar as Functions
  como outro conjunto.
- **Origens:** o CORS e os valores protegidos do chat aceitam o site novo e, na
  transição, o antigo (`LEGACY_HOSTING_ORIGINS`).
- **Em aberto:** redirecionar ou desativar o site antigo, decisão do dono. Os
  passos manuais estão em
  [operacao-renomeacao-javi-chat.md](../operacao-renomeacao-javi-chat.md).

## Atualização: função `api`, webhook na API e revisão sob demanda (#111)

Em 2026-12-19, para simplificar o backend (decisão do dono), a função HTTP
`chatApi` passou a se chamar **`api`**, por ser o backend geral do sistema, e a
cobrança da #10 deixou de ter funções próprias. As seções anteriores ficam como
registro histórico; onde falam da `chatApi`, leia `api`.

- **URL:** `https://us-central1-aichat-a7bbe.cloudfunctions.net/api` (emulador:
  `http://127.0.0.1:5001/aichat-a7bbe/us-central1/api`). Configuração igual à
  da `chatApi` (900 s, concorrência 80, 1 vCPU, 512 MiB), com o
  `STRIPE_WEBHOOK_SECRET` somado aos segredos.
- **Webhook da Stripe:** a função `stripeWebhook` virou a rota
  `POST /webhooks/stripe` da `api`, montada antes do CORS e do
  `express.json()`: só a Stripe chama, e a assinatura `Stripe-Signature`
  confere o corpo cru (`req.rawBody`). A idempotência por `stripeEvents/{id}`
  não muda.
- **Sem `revisarAssinaturas`:** a revisão de hora em hora saiu. O fim do período
  cancelado, o da concessão manual e o da carência de 7 dias (que cancela na
  Stripe) e os meses 2 a 12 do anual são aplicados sob demanda, quando o
  `billingAccounts/{uid}.reviewAt` venceu, nas rotas que leem plano ou saldo
  (`GET /catalog`, envio de mensagem, `GET /me` e `/billing`), e pelos eventos
  da Stripe. Cada mês do anual vale 3 meses contados do início dele. Quem não
  abre o app depois da carência tem a assinatura cancelada pela própria Stripe
  (política de inadimplência de 7 dias no painel).
- **Custo:** uma leitura de `billingAccounts/{uid}` a mais por requisição
  dessas rotas, e nenhum job do Cloud Scheduler para a cobrança.
- **Transição:** a Firebase CLI 15.38.0 aborta o deploy não interativo do
  codebase (`--only functions:ai-chat`) quando o projeto tem funções removidas
  do código, porque pediria confirmação para apagá-las. O workflow passa a
  publicar filtrado por função (`--only functions:ai-chat:api,…`, sem
  `--force`), o que não toca nas antigas. A lista acompanha as exportações do
  `functions/src/index.ts`, e o `cicd-workflow.spec.ts` falha se divergirem.
  Ordem em produção, aprovada pelo Vinicius: IAM; deploy da `main`; apagar a
  `revisarAssinaturas`; trocar o endpoint na Stripe e configurar o
  cancelamento em 7 dias; apagar a `stripeWebhook`; apagar a `chatApi`
  (README, "Cobrança pela Stripe"). Apagadas as antigas, um PR futuro pode
  voltar ao `--only functions:ai-chat` do codebase inteiro.

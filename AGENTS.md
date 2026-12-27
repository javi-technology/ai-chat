# AGENTS.md

Diretrizes do projeto javi-chat (repositório `ai-chat`) para pessoas e agentes. Prevalecem sobre
preferências gerais; a stack é a do
[ADR 0001](docs/adr/0001-stack-e-arquitetura.md) e não se reabre sem novo ADR.

## Idioma

Tudo em **pt-BR**: documentação, comentários, issues, PRs, commits e mensagens
que chegam ao usuário. Ficam em inglês só identificadores de código, nomes de
bibliotecas e códigos de contrato consumidos por máquina (ex.:
`code: 'INSUFFICIENT_BALANCE'`).

## Comandos

| Tarefa                 | Comando                                        |
| ---------------------- | ---------------------------------------------- |
| Instalar               | `npm install`                                  |
| Lint                   | `npm run lint`                                 |
| Formatar / conferir    | `npm run format` / `npm run format:check`      |
| Tipos                  | `npm run typecheck`                            |
| Testes (tudo)          | `npm test`                                     |
| Testes de um workspace | `npm test -w web`, `-w functions`, `-w shared` |
| Testes de layout       | `npm run test:layout -w web` (ver README)      |
| Build                  | `npm run build`                                |
| Frontend local         | `npm start -w web`                             |
| Emuladores             | `npm run emulators` (ver README)               |

Antes de cada commit: `npm run format`, `npm run lint`, `npm run typecheck` e
`npm test`. Não há hook de pre-commit; o CI repete tudo e a branch protection da
`main` exige PR e os checks do CI/CD verdes antes do merge (lista no README,
seção CI/CD).

## Estrutura

- `web/`: Angular + Tailwind CSS. Testes em `*.spec.ts` ao lado do código,
  Vitest + jsdom (`ng test`), sem navegador real. Só os `*.layout.spec.ts`
  (`test:layout`, target `test-layout` do `angular.json`) rodam em Chromium
  headless, em 320, 359, 360 e 1440 px (`web/src/testing/layout.ts`); mudança de
  layout em tela coberta roda também esse script.
- `functions/`: Cloud Functions 2ª geração em `us-central1`,
  `codebase: "ai-chat"`. O app Express fica em `src/app.ts` (testado com
  supertest); `src/index.ts` só publica as funções. Bundle com `tsup` em `lib/`.
- `shared/`: schemas `zod` do contrato da API. O `tsup` embute o pacote no
  bundle das Functions, porque o deploy só envia `functions/`. Dependência de
  runtime usada por `shared/` também precisa estar em `functions/package.json`.

## Fluxo de trabalho

1. **Issue antes do código**, nos templates de `.github/ISSUE_TEMPLATE/`
   (Contexto / DoR / DOD), título `[Feature] - ...` ou `[Bug] - ...` (formato
   só de issue) com a label `enhancement` ou `bug`. Sem project board: as issues do repositório são o
   backlog.
2. **Branch `issue-<N>`** a partir da `main` atualizada. Nunca commitar na
   `main`.
3. **TDD estrito**: teste falhando (red) → mínimo para passar (green) →
   refatorar. Nenhum código de produção sem teste falhando antes. Nunca
   commitar com teste falhando.
4. **Commits** `<tipo>(#<N>): <descrição no imperativo>` (tipos `feat`, `fix`,
   `test`, `refactor`, `chore`, `docs`, `style`), pt-BR, até 72 caracteres,
   atômicos.
5. **PR** de `issue-<N>` para `main` com o template
   (`.github/PULL_REQUEST_TEMPLATE.md`) e `Closes #N`, **título** no mesmo
   padrão dos commits, `<tipo>(#<N>): <descrição no imperativo>` (`!` antes
   dos dois-pontos para breaking change), nunca `[Feature] - ...`: o squash
   merge usa o título do PR como commit na `main`, e a versão sai dele. O
   workflow `Título do PR` (`pr-title.yml`, #117) confere ao abrir, atualizar
   ou renomear o PR. CI verde é obrigatório; merge na `main` equivale a
   publicar.

## Convenções

- **Segredos** só no Secret Manager (`defineSecret`) ou em
  `functions/.secret.local` no emulador. Nada de chave em arquivo versionado.
- **Ausência de dado não é zero**: custo, saldo ou cotação desconhecidos são
  "sem dado", nunca `0`.
- **Dinheiro** em inteiros: micropontos (1 ponto = 1.000.000) e nano-USD. A
  conversão de custo em pontos é só `nanoUsdToMicropoints`
  (`functions/src/billing/conversion.ts`), com arredondamento para cima. Toda
  mutação passa pelo módulo `billing`, em `runTransaction`, e o ledger só
  recebe `create()` (ADR 0001); o teste `immutability.spec.ts` confere.
- **Erros de negócio** pela classe `HttpError` e suas fábricas
  (`functions/src/errors.ts`), com o `errorHandler` no fim do app.
- **Erros da API**: `{ code, message }`, `code` em inglês maiúsculo e `message`
  em pt-BR; 5xx não expõe detalhe interno.
- **Log estruturado** com o `logger` do `firebase-functions` (evento + campos).
  Nunca logar corpo de mensagem, token ou dado pessoal/financeiro. Erro
  capturado vai por `errorLogFields` (`functions/src/error-log.ts`: nome e
  código, sem a mensagem).
- O cliente **nunca escreve** no Firestore; as rules negam escrita.

## Notas para as próximas issues

- **Nome do produto (desde a #96)**: o usuário vê sempre `javi-chat`, nessa
  grafia (`web/src/brand.spec.ts` varre a web). Seguem `ai-chat` só os
  identificadores internos: repositório, pacotes `@ai-chat/*`, `codebase` e
  projeto `aichat-a7bbe` (`functions/src/ops/product-identifiers.spec.ts`). O
  site do Hosting é o `javi-chat`; as origens do antigo ficam em
  `LEGACY_HOSTING_ORIGINS` (`functions/src/index.ts`) até ele ser desativado
  (`docs/operacao-renomeacao-javi-chat.md`). O classificador e a política de
  segurança (`functions/src/safety/policy.ts`) usam `javi-chat`; o `ai-chat` só
  aparece ali como nome antigo, e o gatilho (`trigger.ts`) reconhece os dois
  (#98). Mudar o `CLASSIFIER_POLICY` exige reavaliar contra o modelo real.
- **Firestore** (desde a #7): projeto Firebase próprio `aichat-a7bbe`
  (`.firebaserc`), banco padrão `(default)` em `nam5` (multirregião EUA; as
  Functions ficam em `us-central1`, perto dele, desde a #41; ver ADR 0001) na seção
  `firestore` do `firebase.json`, `firestore.rules` e `firestore.indexes.json` na raiz. Os
  testes das Functions rodam sob `firebase emulators:exec` (Java 21+ local e no
  CI) e dividem o emulador, por isso sem paralelismo entre arquivos; use
  `testUid()` de `functions/src/testing/firestore.ts` para isolar carteiras.
- **Fator pontos/USD**: lido de `config/billing.conversionRateId` →
  `conversionRates/{id}.pointsPerUsd`. Sem fator configurado o billing falha
  fechado (`503 CONVERSION_RATE_UNAVAILABLE`); o documento é criado na operação, não
  por seed no código.
- **Chat (desde a #9)**: rotas em `functions/src/chat/` (`GET /catalog`,
  `PATCH/DELETE /conversations/:id`, `POST /conversations/:id/messages` e
  `POST /messages` para chat novo, com SSE `start`/`delta`/`done`/`error`).
  Não há `POST /conversations`: a conversa nova nasce na transação da
  primeira mensagem aceita e o id vai no `start`, então envio recusado não
  deixa conversa vazia. O envio faz `worstCaseNanoUsd` →
  `reserve` (no máximo 2 reservas `open` por usuário, `429 TOO_MANY_STREAMS`)
  antes da OpenRouter, `settle` com o `usage` do último chunk,
  `markPendingCost` no abort ou sem `usage`, `releaseReservation` em erro
  antes do stream. Desconexão: `res.on('close')` com `!res.writableEnded`
  aborta a OpenRouter. O cliente gera um `requestId` novo a cada envio.
  Desde a #123, a `idempotencyKey` do envio é da mensagem, não da requisição:
  o reenvio do rascunho devolvido intacto ao compositor a repete (com
  `requestId` novo), e editar o texto, trocar o anexo ou a conversa gera outra.
  A conversa nova e a mensagem do usuário têm id `sha256(uid:chave)`;
  `requireUnsentMessage` recusa antes da reserva e o `appendUserMessage`
  confere de novo na transação que grava, com `409 MESSAGE_ALREADY_SENT` e o
  `conversationId`, que a web abre sem devolver o texto ao campo.
- **Catálogo**: `plans/{planId}` e `models/{id}` criados na operação, sem seed
  no código (README, "Documentos criados na operação"); faltando, `503
PLAN_UNAVAILABLE`/`MODEL_UNAVAILABLE`. No emulador, `npm run seed:emulator
-w functions`. A franquia do período entra em `GET /catalog` e no envio
  (`ensureAllowance`); o valor por plano ainda é pendente do bloco 3.
- **Modelos no seletor (#92, #102)**: `plans/{planId}.models` liga cada
  marca (`claude`, `gpt`, `gemini`, `BRANDS` em `shared`) a um `models/{id}`.
  O assinante escolhe entre os do plano e os dos planos inferiores; o
  `GET /catalog` os devolve por marca, sem repetir o mesmo id nela, do mais caro
  para o mais barato (empate: plano mais alto antes), sem nome técnico nem plano
  de origem, e o envio recusa outro modelo com `403 MODEL_NOT_IN_PLAN`. Todos
  usam o saldo e os limites do plano do assinante. O `tiers` do plano é
  ignorado; o `tier` do modelo segue para o raciocínio e o modelo reserva. O conjunto fica num
  ponto só (`functions/src/chat/active-models.ts`). Não há rebaixamento
  automático: saldo curto dá `402` com alternativas. Só quando o saldo pago não
  cobre o pior caso mínimo (5 tokens de entrada e o `maxTokens` do plano) do
  mais barato dos acessíveis valem só os modelos e os limites do Free
  (`effectivePlan`), com `freeModels: 'free_quota'` no catálogo. O saldo do
  gatilho é o `summarizeBalance` da #91 sem a cota do Free (desconta o reservado
  e o pacote vencido sem baixa), lido no mesmo instante da franquia. A cota só
  paga nesse modo. Plano inferior ilegível fica de fora; sem `plans/free`, a
  cota não entra.
  O envio resolve o conjunto logo depois do `readModel`, antes de imagem,
  histórico e contexto. A web mostra o aviso da cota no log e, no
  `403 MODEL_NOT_IN_PLAN`, recarrega o catálogo mantendo a marca. O
  `ModelPicker` agrupa por marca e nunca mostra nome técnico nem o plano do
  modelo. Ícones em
  `web/src/app/features/chat/brand-icon/` (lobe-icons, MIT; ver README).
  Nos testes, o `seedChat` põe o modelo novo como o `gpt` do plano; teste com
  Pro também precisa gravar `plans/plus`, que o emulador guarda entre arquivos.
- **Modelo reserva (desde a #131)**: o envio manda até 2 alternativas em
  `models` (`fallbackCandidates`, `functions/src/chat/fallback-models.ts`:
  ordem e filtros). O `reserve` tira as que não cabem no saldo, bloqueia o mais
  caro e grava `fallbacks` na reserva; o `settle` absorve a política no preço de
  quem respondeu. Compare o modelo servido só por `isServedBy`
  (`functions/src/openrouter/served-model.ts`), porque a OpenRouter acrescenta a
  data da versão ao slug. A troca vai em `fallback` (marcas) na mensagem e no
  `done`. Nos testes, dois modelos da mesma faixa no plano já geram `models` e
  mudam o valor bloqueado. O `402` de orçamento em voo
  (`openrouter_in_flight_budget`) é `503 SERVICE_BUSY`, nunca
  `openrouter.out_of_credits`.
- **Sincronização do catálogo (desde a #86)**: `sincronizarModelos`
  (`onSchedule` às 03:00 de `America/Sao_Paulo`, `maxInstances: 1`) chama
  `runModelSync` (`functions/src/catalog/sync.ts`), que lê o
  `GET /api/v1/models` (`functions/src/openrouter/models.ts`) e só atualiza os
  `models/{id}` existentes (por `openrouterId`): preço, `contextTokens`,
  `inputModalities` e `imageNanoUsdPerImage`. Não cria modelo nem mexe em
  `name`, `tier`, `overrides` ou `hidden` manual; modelo ausente vira
  `hidden` + `hiddenBySync` e volta sozinho; desde a #125, o mesmo vale para
  modelo fora do `GET /api/v1/endpoints/zdr`
  (`functions/src/openrouter/zdr.ts`), e falha nessa lista só deixa o `hidden`
  como está, sem lançar. Falha do catálogo não grava nada e lança (retry do
  agendador). Preço da OpenRouter (string em USD) vira nano-USD só
  por `decimalUsdToNanoUsd`, arredondando para cima. Desde a #134, preço que
  varia mais que `config/catalog.priceAlertPercent` (padrão 20) entra sozinho e
  gera `catalog.sync_price_alert` por modelo (`catalog/price-alert.ts`). Nos testes, `fetch`
  simulado; o `sync.spec.ts` limpa a coleção `models` antes de cada teste.
- **Pacotes de franquia (desde a #91)**: `wallets/{uid}.franchiseLots` guarda
  um pacote por concessão (`functions/src/billing/lots.ts`, funções puras);
  `franchiseMicropoints` é a soma. Plano pago: pacote mensal de 3 meses, teto
  de 2× a franquia mensal do plano atual; Free: franquia do dia, que vence à
  meia-noite de São Paulo. O acerto consome cota do Free → pacotes em FIFO →
  recarga. Vencido recebe a baixa `expiration` (`billing/expiration.ts`) só no
  que não está reservado; o passe roda nas transações de concessão, reserva,
  acerto e liberação, que recebem `now` (repasse o relógio injetado). Planos
  em `PLAN_DEFINITIONS` (`@ai-chat/shared`); resumo do saldo em
  `summarizeBalance`, devolvido no `GET /catalog` (`balance`). A carteira é
  lida só por `parseWallet` (`@ai-chat/shared`), que falha fechado em valor
  fora do formato (ver ADR); fixture de teste precisa gravar carteira e
  pacotes completos, e só o pacote `legacy` pode ser negativo.
- **Plano no custo (desde a #130)**: o `planId` do usuário no momento da
  operação fica na reserva (`reserve` o exige), nos lançamentos `usage` e
  `refund` (copiado da reserva no acerto e na reconciliação, nunca relido do
  perfil), em `safetyCalls` e na grátis do dia em `imageQuotas/{uid}`. É o plano
  da assinatura, mesmo quando valem os modelos do Free (`free_quota`). Campo
  ausente ou `null` é registro antigo: "sem dado", nunca Free suposto.
- **Relatório mensal (desde a #135)**: `functions/src/reports/`, só para o papel
  `admin` (`requireAdmin`), contrato em `shared/src/monthly-report.ts` e regras no
  README. `null` é "sem dado". Custo novo pago pelo produto fora do ledger precisa
  entrar no relatório. `imageCosts` e `classifierCosts` não guardam usuário (ficam
  depois da exclusão da conta); o ledger entre usuários só é lido por
  `usageCostsBetween` (`billing/ledger.ts`).
- **Testes do chat**: a OpenRouter é sempre simulada
  (`functions/src/testing/openrouter.ts` e `testing/chat.ts`); o `createApp`
  recebe `openrouterFetch`. Nunca chamar a API real nos testes.
- **Web do chat**: conversas, mensagens e saldo vêm do Firestore em tempo real
  (`ChatData`, rules só de leitura do dono); catálogo e envio pela API
  (`ChatApi`, `fetch` com `AbortController` no envio).
- Configuração da `api` (a antiga `chatApi`, renomeada na #111; timeout 900 s, concorrência 80, 1 vCPU, 512 MiB)
  está no `index.ts`, conforme o ADR. O CORS das origens do Hosting fica em
  `functions/src/cors.ts`.
- **Autenticação (desde a #8)**: rota do chat usa `requireAiChatUser`
  (`functions/src/account/require-user.ts`): ID token válido, e-mail verificado
  (`403 EMAIL_NOT_VERIFIED`) e perfil `users/{uid}` (`403 PROFILE_REQUIRED`). O
  `createApp` recebe as dependências (`db`, `verifyIdToken` com checagem de revogação, `ipHashSecret`)
  e os testes usam `fakeIdToken` de `functions/src/testing/auth.ts`; o fluxo
  real roda contra o emulador do Auth (`auth-flow.spec.ts`).
- **Perfil e termos**: `users/{uid}` nasce em `POST /me` com `termsVersion`,
  `privacyVersion` e `termsAcceptedAt`, lidos de `config/legal` (criado na
  operação, sem seed; sem ele `503 TERMS_VERSION_UNAVAILABLE`).
- **Exclusão de conta**: `DELETE /me` apaga `users/{uid}`, carteira e as
  conversas em `conversations/{id}` (campo `uid`, subcoleção `messages`); o
  chat grava nesse formato (`functions/src/chat/conversations.ts`, que usa o
  `CONVERSATIONS` de `functions/src/account/deletion.ts`). **Nunca** apagar o usuário do Firebase
  Auth (compartilhado com outros apps); um teste confere.
  A exclusão grava `accountDeletions/{uid}` na transação e o apaga no fim;
  rota nova do chat recusa com `409 ACCOUNT_DELETION_PENDING` enquanto ele
  existir (`requireAiChatUser` já faz).
  O ledger do cliente só é legível a partir de `users/{uid}.accountEpoch`
  (rules): a tela que listar o ledger precisa expor esse campo no `/me` e
  filtrar `createdAt >= accountEpoch`.
- **CI/CD (desde a #66)**: `.github/workflows/ci-cd.yml` roda versão,
  auditoria, lint, build e testes da API e do web; em push na `main`, cria a
  tag `vX.Y.Z` e faz o deploy, que espera a aprovação do dono no environment
  `production` e publica só o commit validado (README, seções CI/CD e Deploy).
  Os nomes dos jobs são os checks obrigatórios da `main`; não renomear sem
  atualizar a proteção. As invariantes ficam em
  `functions/src/ops/cicd-workflow.spec.ts`; ao mexer no workflow, rode também
  o `actionlint`. A versão segue o tipo do commit (`feat` → minor, `!` ou
  `BREAKING CHANGE:` → major, o resto → patch). Desde a #117 o título do PR
  é conferido no workflow à parte `pr-title.yml` (job `Validar título do PR`),
  com a regra em `functions/src/ops/pr-title.ts`, que reaproveita os
  `COMMIT_TYPES` e o `BREAKING_MARK` do `next-version.ts`; o `ci-cd.yml` fica
  sem `edited`, para renomear o PR não repetir nem cancelar a CI. Desde a #111 o deploy das
  Functions é filtrado por função (`--only functions:ai-chat:<nome>,…`): função
  nova exportada no `index.ts` entra também nessa lista, senão o teste falha
  (motivo e volta ao codebase inteiro no README, "Troca para a `api`").
- **Rate limit e abuso (bloco 6, desde a #8)**: a rota de mensagem do chat
  usa `requireAiChatUser` seguido de `rateLimitMessages`
  (`functions/src/abuse/rate-limit.ts`), com um `MemoryRateLimiter` criado no
  `chatRoutes`; `POST /me` já tem `rateLimitProfileCreation`, e as rotas
  autenticadas passam por `detectAutomation`. Limites em `config/rateLimits`
  (padrão no código); o IP só entra como HMAC com o segredo `IP_HASH_SECRET`.
  `rateLimits` e `abuseSignals` têm TTL por `expiresAt`
  (`firestore.indexes.json`).
- **Telefone no Free**: `requireAiChatUser` exige o claim `phone_number` do
  plano Free (`403 PHONE_NOT_VERIFIED`); o plano vem de `users/{uid}.planId`
  (`free` quando ausente) e o perfil devolve `planId`. Nos testes, use
  `fakeIdToken({ uid, phoneNumber })`; o fluxo real com SMS usa os códigos de
  teste do emulador do Auth.
- **Guardrails (desde a #57)**: `functions/src/safety/` (ver
  `docs/guardrails-seguranca.md`). O envio verifica a entrada antes de reservar
  (`inspectInput`, que exige `config/safety` válido em todo envio desde a #104;
  o `seedChat` já o grava nos testes) e a resposta inteira antes de entregar (`inspectOutput`); o
  SSE só manda `start`, um `delta` com a resposta aprovada e `done`. O
  classificador só roda quando o gatilho marca a etapa; nos testes ele é sempre
  simulado (`functions/src/testing/safety.ts`, `safetyFetch` no `createApp`) e
  o `chatApp` sem simulação falha fechado. O custo do classificador fica em
  `safetyBudget`/`safetyCalls`, nunca na carteira ou no ledger. O limite de
  32 mil tokens fica só em `safety/context-limit.ts`.
- **Limite diário global (desde a #132)**: `functions/src/spend/` (ver
  `docs/limite-diario-de-gasto.md`). O gasto da chave principal soma em
  `globalSpend/{dia}_{parte}` na transação do `settle`, do `markPendingCost`
  (pior caso provisório) e do `releaseReservation`; custo fora de reserva usa
  `recordSpend`. Rota nova que chama a OpenRouter precisa do
  `requireServiceOpen` antes de cota e reserva (`429 SERVICE_PAUSED`). US$ 10
  param o uso grátis do Free (conta Free com saldo pago segue com reserva
  `paidOnly` e recebe a pausa com `paidBalance: true`, que é só aviso) e US$ 30
  param todos, ou os valores de `config/spendLimits`. Nos
  testes, use um dia só do arquivo e `clearSpend`/`seedSpend`
  (`functions/src/testing/spend.ts`): o contador é um só no emulador.
- **Imagem no chat (desde a #83)**: `images` opcional no envio (1 por
  mensagem, data URL); a API confere formato pelos bytes e tamanho
  (`functions/src/chat/images.ts`) antes do schema, recusa modelo sem `image`
  em `inputModalities` (`422 IMAGE_NOT_SUPPORTED`) e grava a imagem em
  `conversations/{id}/attachments/{attId}` (a mensagem só guarda a
  referência). Cada imagem soma `IMAGE_TOKENS_ESTIMATE` ao contexto e ao pior
  caso, mais `imageNanoUsdPerImage` quando o modelo cobra; o acerto segue pelo
  `usage`. Só a imagem da mensagem atual vai ao modelo e é contada (#105); as do
  histórico viram `[imagem]` no texto, sem ler os anexos. O classificador recebe
  `[imagem]` e a resposta a uma mensagem com imagem é sempre classificada. No
  web, o `ImageEncoder` reduz e recomprime (falso nos testes, o jsdom não tem
  canvas).
- **Geração de imagem (desde a #126)**: `POST /images` e
  `POST /conversations/:id/images` (`functions/src/chat/generate-image.ts`)
  chamam a `POST /api/v1/images` da OpenRouter (`openrouter/images.ts`) com o
  modelo `models/gemini-3-1-flash-lite-image` (`IMAGE_MODEL_ID`), só a
  descrição atual. A imagem vai para o Storage pelo `ImageStore`
  (`functions/src/storage/image-store.ts`), injetado no `createApp`; nos
  testes, `testImageStore()` no emulador do Storage e a OpenRouter simulada
  com `imageResponse`. `storage.rules` nega tudo ao cliente. Free: desde a
  #151, 5 grátis por dia (`FREE_IMAGES_PER_DAY` em `shared`), sem limite por
  conversa; `imageQuotas/{uid}` guarda o `day` de São Paulo e um pedido por
  `requestId` em `holds`, contados e tomados na transação da mensagem
  (`chat/image-requests.ts`); o registro antigo, de um pedido só, conta como
  uma das cinco. O catálogo devolve `dailyFree: { remaining, limit }` só no
  Free fora da pausa do nível 1. O `imageQuotas/{uid}` **sobrevive à
  exclusão da conta**, como o marcador de franquia no ledger: o login não é
  apagado, quem se recadastra volta no mesmo uid e, sem ele, ganharia outra
  grátis no mesmo dia; não tem dado pessoal (`deletion.spec.ts` confere). Estorno total sem imagem
  (`refund` no `settle`, `refundOnSettle` na reconciliação).
- **Intenção de imagem no prompt (desde a #152)**: `detectImageIntent`
  (`shared/src/image-intent.ts`) roda só no navegador e devolve `clear`,
  `ambiguous` ou `none`; nos casos novos, acrescente o exemplo em
  `image-intent.spec.ts`, sempre errando para o `none`. `clear` só com o
  imperativo de geração no início da frase, no máximo depois da cortesia de
  `COURTESY_PREFIX` (lista fechada; não amplie listas de negação), e sem
  recusa, pergunta de como fazer ou termo técnico em nenhum ponto antes do
  verbo, mesmo em outra frase: qualquer outra coisa antes dele rebaixa para
  `ambiguous`, ou `none` quando a recusa ou a pergunta fica colada ao verbo.
  Só "." "!" "?" abrem frase nova; vírgula e ";" separam a oração (o caso fica
  `ambiguous`); ":", travessão, hífen e quebra de linha não separam nada.
  Negação com outro pedido explícito é
  `ambiguous`, e o verbo explícito vence os filtros técnico e de texto que vêm
  depois dele. O cartão de
  desambiguação é uma mensagem `kind: 'image_intent'` com `intent`
  (`pending`, `image`, `text`, `dismissed`) e a conversa aponta o pendente em
  `pendingIntentId`; ele fica fora do `listMessages` (contexto). Toda
  transação que grava mensagem passa pelo `resolvePendingIntent`
  (`chat/conversations.ts`): mensagem nova do usuário ou cartão novo
  descartam o pendente, e a escolha (`intentId` no envio ou na geração) o
  marca, com `409 IMAGE_INTENT_NOT_PENDING` para cartão que não é o pendente.
  A web só mostra o pendente (`toMessage`).
  Na falha da imagem depois do `start`, `failImageRequest` grava
  `failedImageMessageId` na conversa só se a descrição ainda é a última
  pergunta (nunca no cancelamento antes do `start`); `retryOf` (envio ou
  geração) reaproveita essa descrição pelo `reuse` do `appendUserMessage`, que
  não grava outra mensagem e recusa com `409 MESSAGE_NOT_RETRYABLE` se o
  ponteiro mudou. Toda mensagem nova apaga o ponteiro. A escolha e a nova
  tentativa valem na transação antes do `beforeWrite` (grátis do dia) e, no
  envio de texto, antes de abrir o stream da OpenRouter: a perdedora de uma
  corrida sai com o 409 sem chamada paga. Erro depois do stream aberto libera
  com `unknownCost`. O schema recusa `intentId` com `retryOf` e, no envio,
  qualquer um deles com `images`. Testes de corrida em
  `image-choice-race.spec.ts` (a outra aba entra pelo classificador simulado).
- **Cobrança (desde a #10)**: Stripe em `functions/src/payments/`, atrás de
  `BILLING_ENABLED` (desligada por padrão; ver README, "Cobrança pela
  Stripe"). O deploy gera `functions/.env.aichat-a7bbe` (não versionado) a
  partir da variável de repositório `BILLING_ENABLE`: só `true` liga. O cliente Stripe é o `StripeGateway` injetado (`gateway.ts`); nos
  testes, sempre o `fakeGateway` de `functions/src/testing/stripe.ts`, nunca a
  API real. O webhook (rota `POST /webhooks/stripe` da `api` desde a #111, antes do CORS e
  do `express.json()`; `webhook-app.ts` e `webhook.ts`) confere
  a assinatura, registra cada evento em `stripeEvents/{id}` (replay) e só aplica
  estado de assinatura com `created` igual ou mais novo (`syncSubscription`).
  O plano efetivo sai de `resolveEntitlement` (`entitlement.ts`): concessão
  manual vigente, depois a Stripe (carência de 7 dias no `past_due`,
  cancelamento no fim do período); fica em `billingAccounts/{uid}` e é copiado
  em `users/{uid}.planId` com `planSource`. Assinante `stripe` recebe a
  franquia no `invoice.paid` de cada ciclo (`allowance-<assinatura>-<dia>`),
  não por mês civil (`ensureAllowance` pula); no anual, um mês por vez
  (`annual.ts`, `annualCycle` na conta). Sem função agendada (#111): o
  `reviewAccount` (`accounts.ts`), chamado no `GET /catalog`, no envio, no
  `GET /me` e nas rotas de `/billing` quando o `reviewAt` venceu, rebaixa no
  fim do período cancelado e da concessão, cancela na Stripe no fim da carência
  e concede os meses do anual já iniciados (`creditDueAnnualMonths`, validade
  contada do início do mês); o evento da assinatura concede esses meses antes
  de mudar o estado. Recarga de R$ 10 a R$ 500 convertida pelo `pointsPerBrl` da
  versão gravada no checkout (`creditStripeTopUp`). Cada pagamento fica em
  `stripePayments/{paymentIntentId}` (`charges.ts`); reembolso (só a equipe,
  `POST /admin/refunds`, CDC) e contestação passam por `reversePayment`, que
  cancela a assinatura e retira o não usado com o lançamento `payment_reversal`
  (`billing/reversal.ts`). Excluir a conta cancela a assinatura
  (`cancelSubscriptionOnDeletion`). Concessão manual em `/admin/grants/*`, com o
  claim `javiChatRole` e auditoria em `adminAudit`. Log sem payload da Stripe.
- **E-mails do Auth (desde a #8)**: nova senha e reenvio da verificação vão
  por `POST /auth/password-reset` e `POST /auth/verification-email`
  (`functions/src/auth/email-routes.ts`), com limite por IP e HMAC do e-mail
  e envio pelo `sendOobEmail` (conta de serviço, sem apiKey). O web não chama
  o Firebase direto para esses fluxos; o login continua no Firebase.

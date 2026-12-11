# ai-chat

Chat com modelos de IA via OpenRouter, cobrado em pontos internos. A stack e a
arquitetura estão no [ADR 0001](docs/adr/0001-stack-e-arquitetura.md); as
regras de negócio em [docs/](docs/).

## Estrutura

```
web/        Angular + Tailwind CSS (SPA no Firebase Hosting, site ai-chat-javi)
functions/  Cloud Functions for Firebase 2ª geração, TypeScript (codebase ai-chat)
shared/     contratos zod usados pelo web e embutidos no bundle das Functions
docs/       regras de negócio, análises e ADRs
```

É um monorepo com **npm workspaces**: um `npm install` na raiz instala tudo.

## Pré-requisitos

- Node 22 (versão em `.nvmrc`) e npm 11
- Java 21+, exigido pelo emulador do Firestore (os testes das Functions rodam
  nele). A Firebase CLI vem nos devDependencies (`npx firebase`).

## Instalar

```sh
npm install
```

## Rodar localmente

Frontend sozinho (http://localhost:4200):

```sh
npm start -w web
```

Firebase Emulator Suite (Auth, Functions, Firestore e Hosting; interface em
http://localhost:4000):

```sh
npm run build -w web     # o emulador de Hosting serve web/dist/web/browser
npm run emulators        # builda as Functions e sobe os emuladores
```

A API responde em
`http://localhost:5001/aichat-a7bbe/us-central1/chatApi/health`. Em produção a
`chatApi` fica em `https://us-central1-aichat-a7bbe.cloudfunctions.net/chatApi`:
as Functions rodam em `us-central1`, perto do banco `(default)`, que fica na
multirregião `nam5` (local do banco, não região das Functions).

O `ng serve` usa `src/environments/environment.development.ts`, apontado para
os emuladores (Auth em `127.0.0.1:9099` e a API acima). O link de verificação de
e-mail e o de nova senha aparecem no log do emulador do Auth, sem envio real.
Com os emuladores no ar, popule o Firestore do emulador com os documentos que a
operação cria em produção (termos, fator pontos/USD, planos e modelos):

```sh
npm run seed:emulator -w functions
```

O seed usa valores **só de desenvolvimento** e recusa rodar sem
`FIRESTORE_EMULATOR_HOST` (o script aponta para `127.0.0.1:8080` quando a
variável não vem definida). Para o chat responder no emulador, o
`functions/.secret.local` precisa de uma `OPENROUTER_API_KEY` de verdade; os
testes automatizados nunca chamam a OpenRouter.

O SMS da verificação do celular (plano Free) não sai do emulador: o código
aparece no log do emulador do Auth. O `functions/.secret.local` também precisa
de `IP_HASH_SECRET` (qualquer valor aleatório longo), usado no rate limit, e de
`OPENROUTER_SAFETY_API_KEY`; mensagem marcada pelo gatilho de segurança chama o
classificador com ela (use uma chave de desenvolvimento com limite baixo).

Segredos nunca vão para arquivo versionado. Para o emulador, crie
`functions/.secret.local` a partir do [`.env.example`](.env.example) (o arquivo
está no `.gitignore`).

## Documentos criados na operação (produção)

O código não grava valores de negócio por seed: sem estes documentos no banco
padrão `(default)` do projeto `aichat-a7bbe`, a rota correspondente falha fechado com `503`.

| Documento               | Campos                                                                                                                                                                                            | Sem ele                                                                   |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `config/legal`          | `termsVersion`, `privacyVersion` (strings)                                                                                                                                                        | `503 TERMS_VERSION_UNAVAILABLE` no cadastro                               |
| `config/billing`        | `conversionRateId` (string)                                                                                                                                                                       | `503 CONVERSION_RATE_UNAVAILABLE`                                         |
| `conversionRates/{id}`  | `pointsPerUsd` (inteiro > 0; valor decidido: 2857)                                                                                                                                                | `503 CONVERSION_RATE_UNAVAILABLE`                                         |
| `plans/{free,plus,pro}` | `maxTokens`, `contextTokens` (inteiros > 0), `allowanceNanoUsd` (inteiro ≥ 0, franquia diária no Free e mensal nos pagos), `tiers` (faixas liberadas: `basic`, `standard`, `advanced`, `premium`) | `503 PLAN_UNAVAILABLE` no catálogo e no envio                             |
| `models/{id}`           | `openrouterId` (slug da OpenRouter), `name`, `tier`, `contextTokens`, `promptNanoUsdPerMTokens` e `completionNanoUsdPerMTokens` (nano-USD por milhão de tokens), opcionais `overrides` e `hidden` | o modelo some do catálogo; pedido direto responde `503 MODEL_UNAVAILABLE` |
| `config/rateLimits`     | opcional (bloco 6)                                                                                                                                                                                | vale o padrão do código                                                   |
| `config/safety`         | `promptNanoUsdPerMTokens` e `completionNanoUsdPerMTokens` (preço do classificador `gpt-oss-safeguard-20b`), `providerKeyDailyLimitUsd` (limite configurado na chave dedicada, até 10)             | mensagem suspeita falha com `503 SAFETY_UNAVAILABLE`; as demais seguem    |

Os valores de `plans/*` (`max_tokens`, contexto e franquia) ainda estão
pendentes no bloco 3; o id do documento em `models/` não aceita `/`, por isso o
slug fica em `openrouterId`. Até existir a `sincronizarModelos`, o catálogo é
mantido à mão. Os segredos `OPENROUTER_API_KEY`, `OPENROUTER_SAFETY_API_KEY`
e `IP_HASH_SECRET` ficam no Secret Manager. A `OPENROUTER_SAFETY_API_KEY` é uma
chave da OpenRouter **só do classificador**, com limite de crédito de US$ 10 por
dia configurado no provedor (ver [guardrails](docs/guardrails-seguranca.md)).
Nunca use a chave sem limite de desenvolvimento em produção.

## Testar

```sh
npm test                 # todos os workspaces
npm test -w web          # Angular com Vitest + jsdom (sem navegador)
npm test -w functions    # Vitest + supertest sob os emuladores do Firestore e do Auth
npm test -w shared       # Vitest
```

## Lint, formatação e tipos

```sh
npm run lint             # ESLint (typescript-eslint strictTypeChecked + angular-eslint)
npm run format           # Prettier (escreve)
npm run format:check     # Prettier (só confere, igual ao CI)
npm run typecheck        # tsc estrito em todos os workspaces
```

## Build

```sh
npm run build            # web/dist/web/browser e functions/lib
```

## CI

O workflow [`.github/workflows/ci.yml`](.github/workflows/ci.yml) roda em todo
PR e em push na `main`: formatação, lint, tipos, testes e build. A `main` tem
branch protection: toda mudança entra por PR e o merge exige o check
`Lint, testes e build` verde.

## Deploy

O deploy no projeto Firebase `aichat-a7bbe` é **só manual**, pelo workflow
[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml). Nenhum push,
PR ou agendamento o dispara.

1. **Actions > Deploy > Run workflow**, na branch `main` (o environment só
   aceita branches protegidas).
2. O job fica esperando no environment `production` até um revisor
   (`viniciusks`) aprovar em **Review deployments**.
3. Aprovado, o job roda `npm ci`, formatação, lint, tipos, testes e build, igual
   ao CI, e então publica, nesta ordem:
   - `firestore:rules,firestore:indexes` (banco `(default)`): os índices
     compostos e os TTLs de `rateLimits`/`abuseSignals` do
     `firestore.indexes.json` são usados pelo código e precisam existir antes
     das Functions. Com `--non-interactive`, índices que não estão no arquivo
     não são apagados;
   - espera dos índices: o deploy só pede a criação, e a construção é
     assíncrona. `functions/scripts/wait-firestore-indexes.ts` consulta a API
     do Firestore Admin a cada 15 s até todos os índices do arquivo ficarem
     `READY` e os TTLs `ACTIVE`. Falha com a lista do que faltou após 20 min,
     ou na hora em `NEEDS_REPAIR`. O token vem do `gcloud` e não é impresso;
   - `functions:ai-chat` (região `us-central1`, pelo `setGlobalOptions` do
     `functions/src/index.ts`);
   - checkpoint da API: `GET /catalog` sem token precisa responder
     `401 UNAUTHENTICATED` (até 6 tentativas, a cada 20 s);
   - `hosting:ai-chat-javi`, por último, porque o site aponta para a API.

A Firebase CLI é a do `package-lock.json` (`npx --no-install firebase`), com
`--project aichat-a7bbe --non-interactive`. Um deploy por vez: um segundo
disparo espera o atual terminar.

### Antes do primeiro deploy

- **Secret do repositório `FIREBASE_AICHAT_SA_KEY`**: o JSON da service account
  de deploy do `aichat-a7bbe`. O workflow a entrega à
  `google-github-actions/auth`, que grava a chave num arquivo temporário do
  runner, exporta `GOOGLE_APPLICATION_CREDENTIALS` e apaga o arquivo no fim; um
  passo final (`if: always()`) confere a remoção. A chave nunca é impressa.
- **Segredos das Functions no Secret Manager** do `aichat-a7bbe`, declarados com
  `defineSecret`: `OPENROUTER_API_KEY`, `OPENROUTER_SAFETY_API_KEY` (chave
  dedicada do classificador, com limite de US$ 10/dia na OpenRouter) e
  `IP_HASH_SECRET`. Sem eles o deploy das Functions falha.
- **Preparação única**, feita por um owner do projeto, fora do workflow (a
  service account de deploy não tem permissão para isso):
  - ativar as APIs usadas (Cloud Functions, Cloud Run, Cloud Build, Artifact
    Registry, Cloud Scheduler, Secret Manager, Eventarc, Pub/Sub, Firebase
    Hosting, Firebase Rules e Firestore); `serviceUsageConsumer` só confere;
  - dar `roles/secretmanager.secretAccessor` à conta de runtime das Functions
    (`<número-do-projeto>-compute@developer.gserviceaccount.com`) nos dois
    segredos. Se faltar, a CLI tenta conceder e falha, porque a conta de deploy
    só tem `secretmanager.viewer`;
  - conceder os papéis dos agentes de serviço que a CLI pede no primeiro deploy
    de Functions (`iam.serviceAccountTokenCreator` ao agente do Pub/Sub,
    `run.invoker` e `eventarc.eventReceiver` à conta de runtime). Sem permissão
    de ler o IAM do projeto, a CLI só avisa e mostra os comandos;
  - criar a política de limpeza das imagens uma vez:
    `npx firebase functions:artifacts:setpolicy --project aichat-a7bbe`. Sem
    ela, o deploy `--non-interactive` publica as Functions e termina com erro.
- **Papéis IAM da service account de deploy**, conferidos no código da
  firebase-tools 15.38.0 (no projeto, salvo indicação):

  | Papel                                     | Para quê                                                                                                                |
  | ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
  | `roles/firebasehosting.admin`             | criar versão e release do site `ai-chat-javi`; não há papel menor que publique                                          |
  | `roles/firebaserules.admin`               | criar o ruleset e o release das `firestore.rules`                                                                       |
  | `roles/datastore.indexAdmin`              | criar índices e TTLs e ler o estado deles na espera                                                                     |
  | `roles/cloudfunctions.developer`          | criar e atualizar as funções e enviar o código                                                                          |
  | `roles/run.developer`                     | a CLI lê os serviços do Cloud Run, ajusta concorrência/CPU e lê o IAM do invoker                                        |
  | `roles/iam.serviceAccountUser`            | só na conta de runtime (`…-compute@developer.gserviceaccount.com`), não no projeto: publicar funções que rodam como ela |
  | `roles/cloudscheduler.admin`              | criar e atualizar os jobs das duas `onSchedule`; não há papel predefinido menor que escreva jobs                        |
  | `roles/secretmanager.viewer`              | conferir que `OPENROUTER_API_KEY` e `IP_HASH_SECRET` existem, fixar a versão e ler o IAM do segredo; não lê o valor     |
  | `roles/artifactregistry.reader`           | só no repositório `gcf-artifacts` em `us-central1`: a CLI lê a política de limpeza                                      |
  | `roles/serviceusage.serviceUsageConsumer` | a CLI confere se as APIs estão ativas (não ativa nada)                                                                  |

  **Só no primeiro deploy das Functions**, enquanto a `chatApi` não existe: a
  CLI recusa publicar função HTTPS nova sem
  `cloudfunctions.functions.setIamPolicy` e precisa de
  `run.services.setIamPolicy` para deixá-la pública. Nesse deploy, use
  `roles/cloudfunctions.admin` no lugar de `cloudfunctions.developer` e
  `roles/run.admin` no lugar de `run.developer`, e volte aos menores depois.

  Não há alternativa ampla equivalente: `roles/firebase.admin` não cobre Cloud
  Scheduler nem Secret Manager. Erro de permissão aponta o papel que falta;
  ajuste e registre aqui.

- **Documentos da operação** (seção acima), criados no banco antes de abrir o
  app ao público.

## Contribuir

Fluxo, convenções e comandos para pessoas e agentes estão em
[AGENTS.md](AGENTS.md).

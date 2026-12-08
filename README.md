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
de `IP_HASH_SECRET` (qualquer valor aleatório longo), usado no rate limit.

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

Os valores de `plans/*` (`max_tokens`, contexto e franquia) ainda estão
pendentes no bloco 3; o id do documento em `models/` não aceita `/`, por isso o
slug fica em `openrouterId`. Até existir a `sincronizarModelos`, o catálogo é
mantido à mão. Os segredos `OPENROUTER_API_KEY` e `IP_HASH_SECRET` ficam no
Secret Manager.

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
   - `functions:ai-chat` (região `us-central1`, pelo `setGlobalOptions` do
     `functions/src/index.ts`);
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
  `defineSecret`: `OPENROUTER_API_KEY` e `IP_HASH_SECRET`. Sem eles o deploy das
  Functions falha.
- **Papéis IAM da service account de deploy** no projeto:

  | Papel                                     | Para quê                                                              |
  | ----------------------------------------- | --------------------------------------------------------------------- |
  | `roles/firebasehosting.admin`             | publicar o site `ai-chat-javi`                                        |
  | `roles/firebaserules.admin`               | publicar as `firestore.rules`                                         |
  | `roles/datastore.indexAdmin`              | criar índices e TTLs do Firestore                                     |
  | `roles/cloudfunctions.admin`              | criar e atualizar as Functions e deixar a `chatApi` pública (invoker) |
  | `roles/run.admin`                         | serviços do Cloud Run por trás das Functions 2ª geração               |
  | `roles/iam.serviceAccountUser`            | agir como a conta de serviço de runtime das Functions                 |
  | `roles/cloudscheduler.admin`              | jobs das funções `onSchedule`                                         |
  | `roles/secretmanager.admin`               | a CLI confere os segredos e dá acesso a eles à conta de runtime       |
  | `roles/artifactregistry.admin`            | política de limpeza das imagens das Functions (`gcf-artifacts`)       |
  | `roles/serviceusage.serviceUsageConsumer` | a CLI confere se as APIs necessárias estão ativas                     |
  | `roles/firebaseextensions.viewer`         | o deploy das Functions lista as extensões do projeto                  |

  Alternativa mais ampla: `roles/firebase.admin` com
  `roles/iam.serviceAccountUser`. Erro de permissão no primeiro deploy aponta o
  papel que falta.

- **Documentos da operação** (seção acima), criados no banco antes de abrir o
  app ao público.

## Contribuir

Fluxo, convenções e comandos para pessoas e agentes estão em
[AGENTS.md](AGENTS.md).

# ai-chat

Chat com modelos de IA via OpenRouter, cobrado em pontos internos. A stack e a
arquitetura estão no [ADR 0001](docs/adr/0001-stack-e-arquitetura.md); as
regras de negócio em [docs/](docs/).

## Estrutura

```
web/        Angular + Tailwind CSS (SPA no Firebase Hosting, site ai-chat)
functions/  Cloud Functions for Firebase 2ª geração, TypeScript (codebase ai-chat)
shared/     contratos zod usados pelo web e embutidos no bundle das Functions
docs/       regras de negócio, análises e ADRs
```

É um monorepo com **npm workspaces**: um `npm install` na raiz instala tudo.

## Pré-requisitos

- Node 22 (versão em `.nvmrc`) e npm 11
- Para os emuladores: [Firebase CLI](https://firebase.google.com/docs/cli)
  (`npm install -g firebase-tools`) e Java 21+ (exigido pelo emulador do
  Firestore)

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
npm run emuladores       # builda as Functions e sobe os emuladores
```

A API responde em
`http://localhost:5001/javitech-8797d/southamerica-east1/chatApi/saude`.

Segredos nunca vão para arquivo versionado. Para o emulador, crie
`functions/.secret.local` a partir do [`.env.example`](.env.example) (o arquivo
está no `.gitignore`).

## Testar

```sh
npm test                 # todos os workspaces
npm test -w web          # Angular com Vitest + jsdom (sem navegador)
npm test -w functions    # Vitest + supertest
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
PR e em push na `main`: formatação, lint, tipos, testes e build. Por
convenção, só se mergeia PR com o check verde. O bloqueio automático (proteção
de branch ou ruleset) não está ativo porque o plano atual do GitHub não oferece
o recurso em repositório privado.

Deploy ainda não está automatizado (ver ADR 0001, seção Deploy).

## Contribuir

Fluxo, convenções e comandos para pessoas e agentes estão em
[AGENTS.md](AGENTS.md).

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
`http://localhost:5001/javitech-8797d/southamerica-east1/chatApi/health`.

O `ng serve` usa `src/environments/environment.development.ts`, apontado para
os emuladores (Auth em `127.0.0.1:9099` e a API acima). O link de verificação de
e-mail e o de nova senha aparecem no log do emulador do Auth, sem envio real.
Para o cadastro funcionar, crie no Firestore do emulador o documento
`config/legal` com `termsVersion` e `privacyVersion` (strings); sem ele a API
recusa o aceite (`503 TERMS_VERSION_UNAVAILABLE`). Em produção o mesmo
documento é criado na operação.

O SMS da verificação do celular (plano Free) não sai do emulador: o código
aparece no log do emulador do Auth. O `functions/.secret.local` também precisa
de `IP_HASH_SECRET` (qualquer valor aleatório longo), usado no rate limit.

Segredos nunca vão para arquivo versionado. Para o emulador, crie
`functions/.secret.local` a partir do [`.env.example`](.env.example) (o arquivo
está no `.gitignore`).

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

Deploy ainda não está automatizado (ver ADR 0001, seção Deploy).

## Contribuir

Fluxo, convenções e comandos para pessoas e agentes estão em
[AGENTS.md](AGENTS.md).

# AGENTS.md

Diretrizes do projeto ai-chat para pessoas e agentes. Prevalecem sobre
preferências gerais; a stack é a do
[ADR 0001](docs/adr/0001-stack-e-arquitetura.md) e não se reabre sem novo ADR.

## Idioma

Tudo em **pt-BR**: documentação, comentários, issues, PRs, commits e mensagens
que chegam ao usuário. Ficam em inglês só identificadores de código, nomes de
bibliotecas e códigos de contrato consumidos por máquina (ex.:
`code: 'SALDO_INSUFICIENTE'`).

## Comandos

| Tarefa                 | Comando                                        |
| ---------------------- | ---------------------------------------------- |
| Instalar               | `npm install`                                  |
| Lint                   | `npm run lint`                                 |
| Formatar / conferir    | `npm run format` / `npm run format:check`      |
| Tipos                  | `npm run typecheck`                            |
| Testes (tudo)          | `npm test`                                     |
| Testes de um workspace | `npm test -w web`, `-w functions`, `-w shared` |
| Build                  | `npm run build`                                |
| Frontend local         | `npm start -w web`                             |
| Emuladores             | `npm run emuladores` (ver README)              |

Antes de cada commit: `npm run format`, `npm run lint`, `npm run typecheck` e
`npm test`. Não há hook de pre-commit; o CI repete tudo e a branch protection da
`main` exige PR e o check `Lint, testes e build` verde antes do merge.

## Estrutura

- `web/`: Angular + Tailwind CSS. Testes em `*.spec.ts` ao lado do código,
  Vitest + jsdom (`ng test`), sem navegador real.
- `functions/`: Cloud Functions 2ª geração em `southamerica-east1`,
  `codebase: "ai-chat"`. O app Express fica em `src/app.ts` (testado com
  supertest); `src/index.ts` só publica as funções. Bundle com `tsup` em `lib/`.
- `shared/`: schemas `zod` do contrato da API. O `tsup` embute o pacote no
  bundle das Functions, porque o deploy só envia `functions/`. Dependência de
  runtime usada por `shared/` também precisa estar em `functions/package.json`.

## Fluxo de trabalho

1. **Issue antes do código**, nos templates de `.github/ISSUE_TEMPLATE/`
   (Contexto / DoR / DOD), título `[Feature] - ...` ou `[Bug] - ...` com a label
   `enhancement` ou `bug`. Sem project board: as issues do repositório são o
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
   (`.github/PULL_REQUEST_TEMPLATE.md`) e `Closes #N`. CI verde é obrigatório;
   merge na `main` equivale a publicar.

## Convenções

- **Segredos** só no Secret Manager (`defineSecret`) ou em
  `functions/.secret.local` no emulador. Nada de chave em arquivo versionado.
- **Ausência de dado não é zero**: custo, saldo ou cotação desconhecidos são
  "sem dado", nunca `0`.
- **Dinheiro** em inteiros: micropontos (1 ponto = 1.000.000) e nano-USD. A
  conversão de custo em pontos é só `nanoUsdParaMicropontos`
  (`functions/src/billing/conversao.ts`), com arredondamento para cima. Toda
  mutação passa pelo módulo `billing`, em `runTransaction`, e o ledger só
  recebe `create()` (ADR 0001); o teste `imutabilidade.spec.ts` confere.
- **Erros de negócio** pela classe `ErroHttp` e suas fábricas
  (`functions/src/erros.ts`), com o `tratadorDeErros` no fim do app.
- **Erros da API**: `{ code, message }`, `code` em inglês maiúsculo e `message`
  em pt-BR; 5xx não expõe detalhe interno.
- **Log estruturado** com o `logger` do `firebase-functions` (evento + campos).
  Nunca logar corpo de mensagem, token ou dado pessoal/financeiro.
- O cliente **nunca escreve** no Firestore; as rules negam escrita.

## Notas para as próximas issues

- **Firestore** (desde a #7): banco nomeado `ai-chat` na seção `firestore` do
  `firebase.json`, `firestore.rules` e `firestore.indexes.json` na raiz. Os
  testes das Functions rodam sob `firebase emulators:exec` (Java 21+ local e no
  CI) e dividem o emulador, por isso sem paralelismo entre arquivos; use
  `uidDeTeste()` de `functions/src/testes/firestore.ts` para isolar carteiras.
- **Fator pontos/USD**: lido de `config/billing.conversionRateId` →
  `conversionRates/{id}.pointsPerUsd`. Sem fator configurado o billing falha
  fechado (`503 FATOR_INDISPONIVEL`); o documento é criado na operação, não
  por seed no código.
- **Chat (#9)**: usar `piorCasoNanoUsd` → `reservar` antes da OpenRouter,
  `acertar` com o `usage` do último chunk, `marcarPendenteCusto` no abort,
  `liberarReserva` em erro antes do stream, `preferenciaDeProvedor(faixa)` no
  corpo da chamada e ligar o `tratadorDeErros` no `criarApp`.
- **SSE e desconexão do cliente**: detectar com `res.on('close')` checando
  `res.writableEnded` (fechou antes de terminarmos = cliente desconectou);
  nesse caso abortar a chamada à OpenRouter e deixar a reserva
  `pendente_custo` para a reconciliação.
- **Cota do plano Free**: o mecanismo é `creditarFranquia` (completa até a
  franquia do período); o valor por plano ainda é pendente do bloco 3.
- Configuração da `chatApi` (timeout 900 s, `concurrency`, memória, CORS só
  das origens do Hosting) entra com a issue do chat, conforme o ADR.

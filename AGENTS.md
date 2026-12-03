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
`npm test`. Não há hook de pre-commit; o CI repete tudo e PR com CI vermelho não é
mergeado (a regra é de convenção: o plano do GitHub não permite proteção de
branch no repositório privado).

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
- **Dinheiro** em inteiros (pontos e micro-USD); toda mutação passa pelo módulo
  `billing`, em `runTransaction`, e o ledger só recebe `create()` (ADR 0001).
- **Erros da API**: `{ code, message }`, `code` em inglês maiúsculo e `message`
  em pt-BR; 5xx não expõe detalhe interno.
- **Log estruturado** com o `logger` do `firebase-functions` (evento + campos).
  Nunca logar corpo de mensagem, token ou dado pessoal/financeiro.
- O cliente **nunca escreve** no Firestore; as rules negam escrita.

## Notas para as próximas issues

- **Firestore**: o banco nomeado `ai-chat` (`southamerica-east1`), o
  `firestore.rules` e os testes de rules com `@firebase/rules-unit-testing`
  sob `firebase emulators:exec` entram com a primeira issue que usar o
  Firestore. Essa issue também adiciona a seção `firestore` ao `firebase.json`
  e o Java ao CI.
- **SSE e desconexão do cliente**: detectar com `res.on('close')` checando
  `res.writableEnded` (fechou antes de terminarmos = cliente desconectou);
  nesse caso abortar a chamada à OpenRouter e deixar a reserva
  `pendente_custo` para a reconciliação.
- **Cota do plano Free**: depende da issue #4; não implementar antes dela.
- Configuração da `chatApi` (timeout 900 s, `concurrency`, memória, CORS só
  das origens do Hosting) entra com a issue do chat, conforme o ADR.

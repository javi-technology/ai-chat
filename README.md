# javi-chat

Chat com modelos de IA via OpenRouter, cobrado em pontos internos. A stack e a
arquitetura estão no [ADR 0001](docs/adr/0001-stack-e-arquitetura.md); as
regras de negócio em [docs/](docs/).

O produto se chama **javi-chat** e fica em <https://javi-chat.web.app>. O
repositório, os pacotes `@ai-chat/*` e o codebase das Functions mantêm o nome
interno `ai-chat`, e o projeto Firebase é o `aichat-a7bbe` (#96).

## Estrutura

```
web/        Angular + Tailwind CSS (SPA no Firebase Hosting, site javi-chat)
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

Firebase Emulator Suite (Auth, Functions, Firestore, Storage e Hosting; interface em
http://localhost:4000):

```sh
npm run build -w web     # o emulador de Hosting serve web/dist/web/browser
npm run emulators        # builda as Functions e sobe os emuladores
```

A API responde em
`http://localhost:5001/aichat-a7bbe/us-central1/api/health`. Em produção a
`api` fica em `https://us-central1-aichat-a7bbe.cloudfunctions.net/api` (até a
#111 se chamava `chatApi`):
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

| Documento                            | Campos                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Sem ele                                                                             |
| ------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| `config/legal`                       | `termsVersion`, `privacyVersion` (strings)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | `503 TERMS_VERSION_UNAVAILABLE` no cadastro                                         |
| `config/billing`                     | `conversionRateId` (string)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `503 CONVERSION_RATE_UNAVAILABLE`                                                   |
| `conversionRates/{id}`               | `pointsPerUsd` (inteiro > 0; valor decidido: 2857)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `503 CONVERSION_RATE_UNAVAILABLE`                                                   |
| `plans/{free,plus,pro}`              | `maxTokens`, `contextTokens` (inteiros > 0), `allowanceNanoUsd` (inteiro ≥ 0, franquia diária no Free e mensal nos pagos), `models` (marca → id do `models/{id}`: `claude`, `gpt`, `gemini`, ao menos uma; ver abaixo); opcionais (#91) `label`, `priceBrlCents` e `annualPriceBrlCents` (exibição, #10) e `accumulation` (`{ validityMonths, capMultiplier }` ou `null`), que valem o `PLAN_DEFINITIONS` do código quando ausentes; nos pagos, `stripePriceIds` (`{ month, year }`, ids `price_…` da Stripe, #10)                                                                                                  | `503 PLAN_UNAVAILABLE` no catálogo e no envio                                       |
| `models/{id}`                        | `openrouterId` (slug da OpenRouter), `name`, `tier`, `contextTokens`, `promptNanoUsdPerMTokens` e `completionNanoUsdPerMTokens` (nano-USD por milhão de tokens), opcionais `overrides`, `hidden`, `inputModalities` (cópia de `architecture.input_modalities`; sem `image`, o modelo não aceita imagem), `imageNanoUsdPerImage` (`pricing.image` em nano-USD), `outputModalities` (cópia de `architecture.output_modalities`) e `imageOutputNanoUsdPerMTokens` (`pricing.image_output`, nano-USD por milhão de tokens de imagem gerada, #126), `hiddenBySync` e `zeroPriceFields` (só a `sincronizarModelos` grava) | o modelo some do catálogo; pedido direto responde `503 MODEL_UNAVAILABLE`           |
| `models/gemini-3-1-flash-lite-image` | modelo da geração de imagem (#126): `openrouterId` `google/gemini-3.1-flash-lite-image`, `name`, `tier`, `contextTokens`, os preços de texto, `outputModalities` com `image` e `imageOutputNanoUsdPerMTokens`; fica fora de `plans/{id}.models`                                                                                                                                                                                                                                                                                                                                                                     | `imageGeneration: null` no catálogo e `503 IMAGE_GENERATION_UNAVAILABLE` na geração |
| `config/rateLimits`                  | opcional (bloco 6)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | vale o padrão do código                                                             |
| `config/catalog`                     | `priceAlertPercent` (inteiro maior que zero), opcional (#134)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | alerta de preço da sincronização usa 20%                                            |
| `config/spendLimits`                 | opcional (#132): `level1Usd`, `level2Usd` e `alertPercents` ([limite diário](docs/limite-diario-de-gasto.md))                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | valem US$ 10, US$ 30 e avisos em 50, 80 e 100%                                      |
| `config/safety`                      | `promptNanoUsdPerMTokens` e `completionNanoUsdPerMTokens` (preço do classificador `gpt-oss-safeguard-20b`), `providerKeyDailyLimitUsd` (limite configurado na chave dedicada, até 10)                                                                                                                                                                                                                                                                                                                                                                                                                               | todo envio falha com `503 SAFETY_UNAVAILABLE`, sem reservar (#104)                  |

A franquia de `plans/*` segue a #91 (Free 30 pts/dia, Plus 5.000 pts/mês e
Pro 16.000 pts/mês); com o fator 2857, `allowanceNanoUsd` é 10.500.525 no
Free, 1.750.087.505 no Plus e 5.600.280.014 no Pro (os valores do seed). O id do documento em `models/` não aceita `/`, por isso o
slug fica em `openrouterId`. A curadoria (quais modelos existem, `name`,
`tier`, `overrides`) é feita à mão; preço, contexto e modalidades vêm da
`sincronizarModelos` (abaixo). Os segredos `OPENROUTER_API_KEY`, `OPENROUTER_SAFETY_API_KEY`
e `IP_HASH_SECRET` ficam no Secret Manager. A `OPENROUTER_SAFETY_API_KEY` é uma
chave da OpenRouter **só do classificador**, com limite de crédito de US$ 10 por
dia configurado no provedor (ver [guardrails](docs/guardrails-seguranca.md)).
Nunca use a chave sem limite de desenvolvimento em produção. Alerta de saldo,
recarga, limite da chave principal e o que fazer com o saldo zerado estão em
[docs/operacao-saldo-openrouter.md](docs/operacao-saldo-openrouter.md).

### Cobrança pela Stripe (#10)

A cobrança fica desligada até a variável `BILLING_ENABLED=true` entrar no
ambiente das Functions. Quem a grava é o deploy: o passo "Gravar
BILLING_ENABLED das Functions" gera `functions/.env.aichat-a7bbe` a partir da
variável de repositório `BILLING_ENABLE` (Settings → Secrets and variables →
Actions → Variables; não é segredo). Só o valor exato `true` liga; qualquer
outro, vazio ou variável ausente grava `BILLING_ENABLED=false`, e o valor não é
impresso no log. O arquivo é gerado a cada deploy e não é versionado (fica no
`.gitignore`). Desligada, `GET /billing` mostra os planos com `enabled: false`, o
checkout e as trocas respondem `503 BILLING_DISABLED` e o webhook também, sem
processar nada. A concessão manual (`/admin/grants/*`) funciona sempre. Para
ligar, nesta ordem:

1. **Stripe** (modo de teste primeiro): produtos Plus e Pro com quatro preços
   recorrentes em BRL (Plus R$ 30/mês e R$ 300/ano; Pro R$ 90/mês e R$ 900/ano),
   Pix habilitado (só a recarga usa) e o Customer Portal configurado só para
   trocar o cartão (sem cancelar nem trocar plano: isso passa pela API, para
   valer na renovação).
2. **Endpoint do webhook** apontando para a rota `POST /webhooks/stripe` da
   `api` (`https://us-central1-aichat-a7bbe.cloudfunctions.net/api/webhooks/stripe`,
   desde a #111), com os 9 eventos `checkout.session.completed`,
   `checkout.session.async_payment_succeeded` (Pix da recarga),
   `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed`,
   `charge.refunded` e `charge.dispute.created`.
3. **Segredos** `STRIPE_SECRET_KEY` (chave secreta, `sk_…`) e
   `STRIPE_WEBHOOK_SECRET` (segredo de assinatura do endpoint, `whsec_…`) no
   Secret Manager, com `secretAccessor` para a conta de runtime. Eles precisam
   existir **antes do deploy da #10**, mesmo com a cobrança desligada (pode ser
   um valor provisório, como `desligado`), senão o deploy das Functions falha.
   Os dois vão para a `api` (o webhook vive nela desde a #111); a
   `STRIPE_SECRET_KEY` também vai para a `completeAccountDeletions` (cancela a
   assinatura de quem excluiu a conta).
4. **Preços nos planos**: `functions/scripts/update-plan-prices.ts` grava os
   preços da #10 e os ids dos preços da Stripe em `plans/{plus,pro}`. Sem
   `--apply` só mostra o que mudaria; com `--apply --project aichat-a7bbe`
   grava, com as credenciais de quem opera (nunca no CI).
5. **Fator da recarga**: o campo inteiro `pointsPerBrl` (pontos por real) no
   `conversionRates/{id}` vigente (`config/billing.conversionRateId`). Sem ele,
   a recarga responde `503 TOP_UP_RATE_UNAVAILABLE`. Para mudar o fator, crie
   uma versão nova do documento e aponte o `config/billing` para ela: o checkout
   em andamento credita pela versão em que foi aberto.
6. **Cancelamento automático por inadimplência**: em Billing → Revenue
   recovery (Smart Retries / assinaturas inadimplentes), cancelar a assinatura
   ao fim de **7 dias** sem pagamento. Cobre quem não abre o app depois da
   carência; quem abre já é rebaixado e tem a assinatura cancelada pela
   revisão sob demanda (abaixo).
7. Variável de repositório `BILLING_ENABLE=true` e um novo deploy (o passo do
   deploy grava `BILLING_ENABLED=true` no `functions/.env.aichat-a7bbe`). Para
   desligar, mude a variável para outro valor (ou apague-a) e faça outro deploy.

**Revisão sob demanda (#111).** Não há função agendada para a assinatura: o
`GET /catalog`, o envio de mensagem (`POST /messages` e
`POST /conversations/:id/messages`), o `GET /me` e as rotas de `/billing`
revisam a conta quando o `billingAccounts/{uid}.reviewAt` venceu. Rebaixam para
o Free no fim do período cancelado e da concessão manual, cancelam na Stripe e
rebaixam no fim da carência de 7 dias e concedem, em ordem, os meses do plano
anual já iniciados (`allowance-<assinatura>-<mês>`, validade de 3 meses contada
do início de cada mês, teto de 2×). Os eventos da Stripe seguem aplicando o
estado da assinatura; antes de mudá-lo, concedem os meses do anual já iniciados.

**Troca para a `api` (#111), no painel da Stripe e no Firebase.** A Firebase
CLI 15.38.0 aborta o deploy não interativo de um codebase (`--only
functions:ai-chat`) quando o projeto tem funções que saíram do código: ela
pede confirmação para apagá-las e, com `--non-interactive` e sem `--force`,
recusa. Por isso o workflow publica as Functions filtradas por função
(`--only functions:ai-chat:api,functions:ai-chat:reconcileReservations,…`), o
que publica a `api`, atualiza as demais e não toca nas antigas (`chatApi`,
`stripeWebhook` e `revisarAssinaturas`), que ficam no ar até serem apagadas à
mão. A lista do workflow precisa acompanhar as exportações de
`functions/src/index.ts`: o `functions/src/ops/cicd-workflow.spec.ts` falha se
houver função exportada fora dela ou nome nela que não é exportado. Ordem em
produção:

1. IAM: antes do deploy, as permissões de que ele precisa (a `api` é função
   HTTPS nova; ver "Antes do primeiro deploy").
2. Deploy da `main` pelo workflow (aprovação no environment `production`).
3. Apagar a `revisarAssinaturas` (e o job dela no Cloud Scheduler, se ficar).
4. Na Stripe, em Developers → Webhooks, trocar a URL do endpoint de
   `…/stripeWebhook` para
   `https://us-central1-aichat-a7bbe.cloudfunctions.net/api/webhooks/stripe`,
   mantendo os 9 eventos acima, e conferir uma entrega com `200`. Se criar um
   endpoint novo em vez de editar o atual, grave o `whsec_…` novo em
   `STRIPE_WEBHOOK_SECRET` no Secret Manager. Configurar também o cancelamento
   automático em 7 dias (passo 6 acima).
5. Apagar a `stripeWebhook`, com o endpoint novo ativo na Stripe.
6. Apagar a `chatApi`, por último, com o Hosting novo no ar e estável (abas
   abertas na versão antiga ainda chamam a `chatApi`).

Cada função sai com
`npx firebase functions:delete <nome> --region us-central1 --project aichat-a7bbe`.
Apagadas as três, um PR futuro pode voltar ao `--only functions:ai-chat` do
codebase inteiro (e retirar o teste da lista).

Coleções novas, só das Functions (as rules negam tudo ao cliente):
`billingAccounts/{uid}` (assinatura, concessão manual e plano efetivo),
`stripeCustomers/{customerId}` (uid do cliente), `stripeEvents/{eventId}`
(eventos processados, sem payload), `stripePayments/{paymentIntentId}` (cada
cobrança paga, para o reembolso e a contestação) e `adminAudit/{id}`
(concessões manuais e reembolsos).
O papel da equipe é o custom claim `javiChatRole` (`support` ou `admin`),
definido por quem administra o Auth (por exemplo, com o Admin SDK).

Recarga com valor livre de R$ 10,00 a R$ 500,00. Reembolso pelo CDC só pela
equipe, em `POST /admin/refunds` (primeira cobrança da assinatura ou recarga, em
até 7 dias corridos); a política completa está no bloco 5 de
`docs/regras-de-negocio-chat-ia.md`. Reembolso feito no painel da Stripe chega
pelo `charge.refunded` e tem o mesmo efeito.

### Relatório mensal de custo, receita e margem (#135)

Rotas da `api` só para `javiChatRole: admin` (o suporte recebe 403):

- `GET /admin/reports/monthly/:month` (`AAAA-MM`): relatório do mês.
- `GET` e `PUT /admin/reports/monthly/:month/parameters`: câmbio e taxas,
  lançados à mão em `monthlyParameters/{AAAA-MM}`, com auditoria em `adminAudit`.

O contrato está em `shared/src/monthly-report.ts`. `null` é sempre "sem dado";
zero só aparece quando o valor é zero de fato. O mês é o de São Paulo.

**Câmbio e taxas:** `brlPerUsdE4` (R$ 5,40 = `54000`), `openrouterFeeBps` (sobre
o custo; 5,5% = `550`), `paymentFeeBps` (taxa efetiva da Stripe sobre a receita,
já com o valor fixo por cobrança) e `taxBps` (impostos sobre a receita). O `PUT`
leva os quatro; `null` é "sem dado". A margem exige os quatro.

**Linhas:** `free`, `plus`, `pro`, `no_plan` (custo de lançamento sem plano
gravado, anterior à #130, nunca estimado) e `top_ups` (receita das recargas, que
não têm plano). O consumo pago com recarga fica no plano do usuário, então a
margem por plano sai um pouco subestimada; a total está certa.

**Custo:** lançamentos `usage` do ledger, pela data do acerto (o estorno ao
usuário não reduz o custo), mais o classificador, no plano de quem fez a
chamada, mais a imagem grátis do dia. A imagem paga já está no `usage`; em
`images` ela é só informativa. Chamada do classificador sem custo informado
conta pelo pior caso reservado, com aviso e `marginIncomplete`.

**Receita:** o que o webhook gravou em `stripePayments`, sem consultar a Stripe.
Mensal inteiro no mês em que o período começa; anual em 12 parcelas, com os
centavos que sobram nas primeiras; recarga no mês do pagamento. Reembolso ou
contestação cancela as parcelas seguintes e entra negativo no mês em que
ocorreu. Reembolso parcial feito no painel da Stripe não é registrado e não
aparece aqui.

**Dado faltante:** um lançamento sem o valor deixa sem dado (`null`) o que
depende dele, na linha e no total: consumo, imagem grátis ou paga sem custo, e
pagamento sem valor. A margem fica `null`, a linha e o total saem com
`marginIncomplete: true`, e `warnings` traz um código por tipo. O estorno sem
custo só afeta o valor informativo. Documento malformado não derruba o
relatório: campo ausente vale como sem valor e, se não der para saber o mês ou o
tipo, sai o aviso `invalid_document`; o log (`reports.invalid_document`) leva só a
coleção e o id. Cada aviso traz a contagem dos registros.

**Data ilegível:** data só vale como inteiro de milissegundos ou `Timestamp`,
conforme o campo, de 1970 ao fim de 2099 em São Paulo
(`functions/src/reports/instant.ts`). Cada registro é lido uma vez e tem um
destino só: a soma do seu mês ou `invalid_document`, nunca os dois. O pagamento
com data ilegível (fracionária, de outro tipo ou fora do intervalo) sai no aviso
do relatório de **todo mês**, porque não dá para saber a qual pertence; a imagem,
no mês gravado nela ou, sem ele, também em todo mês. Consulta por data não acha
esses registros, então o relatório lê `stripePayments` e `imageCosts` inteiras.

**Consumo aguardando acerto:** a reserva sem custo definitivo (`open` ou
`pending_cost`) fica fora do custo e não marca a margem como incompleta. O aviso
`usage_cost_pending` só informa quantas foram feitas no mês. O custo real conta na
data do acerto: no mesmo mês, o custo sobe e a margem cai; em outro mês, o mês da
reserva não muda e o custo aparece no mês do acerto.

**Arredondamento:** tudo em inteiros. Custo em reais, taxas e impostos para
cima; receita em dólar e percentual da margem para baixo. O total soma as linhas
já arredondadas.

**Limitação:** os totais do classificador (`classifierCosts/{dia}_{plano}`) e o
registro por imagem (`imageCosts/{id}`) só existem a partir do deploy da #135.
Meses anteriores saem com custo total e margem "sem dado" (`cost_not_recorded`);
o mês do deploy também, com `cost_partially_recorded`. Os `safetyCalls` seguem
vencendo em 35 dias, por isso o total à parte, sem identificar o usuário.

A consulta do ledger usa um índice de grupo de coleção em `createdAt`
(`firestore.indexes.json`), publicado pelo deploy (`firestore:indexes`). O
relatório lê todos os lançamentos do mês: cada consulta custa uma leitura por
lançamento.

### Modelos por plano e marcas (#92, #102)

O seletor do chat mostra só marcas (**Claude**, **GPT** e **Gemini**), com o
ícone de cada uma e, dentro da marca, as opções pelo custo indicativo, nunca o
nome técnico do modelo nem o plano dele. Cada plano liga uma marca a um modelo
em `plans/{planId}.models`; o assinante escolhe também os dos planos inferiores
(Pro vê Pro, Plus e Free; Plus vê Plus e Free; Free vê só Free), sem repetir o
mesmo modelo na marca e do mais caro para o mais barato. Todos são pagos pelo
saldo do plano, pelo custo real, com o `max_tokens` e o contexto do plano do
assinante. O envio recusa modelo de plano superior com
`403 MODEL_NOT_IN_PLAN`. O campo antigo `tiers` dos planos é ignorado; o
`tier` do modelo continua valendo para a regra de raciocínio e para a escolha do
modelo reserva (#131).

| Plano | Claude                       | GPT                    | Gemini                         |
| ----- | ---------------------------- | ---------------------- | ------------------------------ |
| Free  | `anthropic/claude-haiku-5.5` | `openai/gpt-4.1-nano`  | `google/gemini-3.1-flash-lite` |
| Plus  | `anthropic/claude-haiku-5.5` | `openai/gpt-6-luna`    | `google/gemini-3.1-flash-lite` |
| Pro   | `anthropic/claude-opus-5.5`  | `openai/gpt-6.3-astra` | `google/gemini-4-neon`         |

Desde a #125, o Free usa o mesmo Gemini do Plus (`gemini-3-1-flash-lite`, cerca
de 2,86 pontos por mensagem típica, dentro da cota de 30 pontos por dia). O
`google/gemini-2.5-flash-lite` saiu porque não tem endpoint ZDR na OpenRouter, e
o envio exige `zdr: true`: a OpenRouter devolvia 404 e o chat,
`503 MODEL_UNAVAILABLE`. A troca em produção é feita pelo script
`functions/scripts/update-free-gemini.ts` (abaixo, "Troca do Gemini do Free").

Desde a #146, o GPT do Plus é o `openai/gpt-6-luna` (a OpenRouter desativa o
`openai/gpt-4.1-mini` em 14/01/2027) e o `tier` do Gemini 3.1 Flash Lite é
`basic`, o mesmo do Haiku, do Nano e do Luna: na regra de modelo reserva da mesma
faixa (#131), ele serve de reserva também no Free. A mudança em produção é feita
pelo script `functions/scripts/update-basic-tier-catalog.ts` (abaixo, "Faixa do
Gemini e GPT do Plus").

Não há rebaixamento automático: com saldo curto para o modelo escolhido, o
envio responde `402` com as alternativas acessíveis que cabem. Só quando o
saldo pago (plano mais recarga) não cobre o pior caso da menor mensagem (5
tokens de entrada e o `max_tokens` do plano) no mais barato de todos os modelos
acessíveis, o assinante passa a ver e usar só os modelos do Free, com os limites
do Free e o aviso da cota diária (`freeModels: 'free_quota'`; `null` fora
disso). Uma fração de saldo que ainda cubra a mensagem com os limites do Free é
gasta antes; depois entra a cota. Com crédito do plano ou recarga, volta o
conjunto inteiro. A regra fica em `functions/src/chat/active-models.ts`.

**Modelo reserva (#131).** Todo envio leva em `models` até 2 alternativas, que a
OpenRouter tenta em ordem quando o modelo escolhido dá erro (fora do ar, limite
de uso, moderação do provedor). Só entram modelos que o usuário já acessa,
visíveis, da mesma faixa (`tier`), com contexto suficiente e com visão se houver
imagem, do mais barato ao mais caro para a mensagem. Elas podem custar mais que
o escolhido, e o bloqueio é o do mais caro da lista; a alternativa que não cabe
no saldo sai dela, sem `402`. ZDR e `data_collection: "deny"` valem para todos.
O acerto e o ledger usam o modelo que respondeu, e a tela avisa, pela marca,
quando não foi o escolhido. Como o `tier` decide quem substitui quem, confira-o
ao cadastrar um modelo: sozinho na faixa entre os acessíveis, ele fica sem
reserva. A geração de imagem e o classificador seguem sem reserva.

**Antes do deploy da #92**, na operação: criar os `models/{id}` dos slugs
acima com `openrouterId`, `name`, `tier`, preço, `contextTokens` e
`inputModalities` (todos aceitam `image` hoje), conferir os valores no
`GET /api/v1/models` e trocar `tiers` por `models` nos três `plans/*`. A
`sincronizarModelos` atualiza preço e modalidades, mas não cria modelo novo.
Sem `models`, o plano é inválido e o chat responde `503 PLAN_UNAVAILABLE`.

Modelo sem `image` em `inputModalities` recebe `422 IMAGE_NOT_SUPPORTED` quando
a mensagem tem imagem, e a tela avisa e bloqueia o envio. A conversão de imagem
em texto da #85 foi removida; anexos antigos com o campo `description` seguem
abrindo na conversa, e o campo é ignorado (sem migração). Só a imagem da mensagem
atual vai ao modelo; as do histórico viram o marcador `[imagem]` (#105).

#### Troca do Gemini do Free (#125)

Em produção, o `plans/free.models.gemini` passa de `gemini-2-5-flash-lite` para
`gemini-3-1-flash-lite` pelo script `functions/scripts/update-free-gemini.ts`.
Ele muda só esse campo, com precondição de `updateTime` (plano editado no meio
não é sobrescrito), e recusa se o `models/gemini-3-1-flash-lite` não existir,
apontar para outro slug, estiver oculto ou não aceitar imagem. Rodar de novo
depois da troca não grava nada. Não depende do deploy: pode rodar antes dele.
Use as credenciais do gcloud de quem opera, num terminal sem
`FIRESTORE_EMULATOR_HOST`; nunca roda no CI.

```sh
# Simulação: lê o projeto e mostra a troca, sem gravar.
node functions/scripts/update-free-gemini.ts --project aichat-a7bbe
# Aplicar.
node functions/scripts/update-free-gemini.ts --apply --project aichat-a7bbe
```

O `models/gemini-2-5-flash-lite` não precisa ser apagado: sem plano que o use, o
envio o recusa com `403 MODEL_NOT_IN_PLAN`, e a `sincronizarModelos` o oculta
por falta de endpoint ZDR (`hiddenBySync`).

#### Faixa do Gemini e GPT do Plus (#146)

O script `functions/scripts/update-basic-tier-catalog.ts` faz três mudanças em
produção, numa transação só:

- `models/gemini-3-1-flash-lite.tier`: de `standard` para `basic`.
- `models/gpt-6-luna`: cria o documento na faixa `basic` (`LUNA_TIER`, em
  `functions/src/ops/basic-tier-catalog.ts`). Se já existir, corrige só `name` e
  `tier`; preço, contexto e modalidades seguem com a `sincronizarModelos`.
- `plans/plus.models.gpt`: de `gpt-4-1-mini` para `gpt-6-luna`.

Sem `--apply`, ele só mostra o estado atual e as mudanças previstas. Aborta sem
gravar nada se o estado não for o esperado (documento ausente, outro slug, modelo
oculto ou sem imagem, outra faixa no Gemini, outro GPT no Plus, Luna cadastrado
com outro id), se algum dos três documentos, no estado final, não passar no schema
que o app usa para ler o catálogo (`functions/src/catalog/schemas.ts`) ou se qualquer
um deles mudar entre a leitura e a gravação, mesmo sem estar entre os alterados.
Rodar de novo depois da troca não grava nada.

O `--apply` só roda **depois do deploy da #131** e com a confirmação do dono, com
as credenciais do gcloud de quem opera, num terminal sem
`FIRESTORE_EMULATOR_HOST`; nunca roda no CI.

```sh
# 1. Simulação: confira o estado atual e as mudanças previstas.
node functions/scripts/update-basic-tier-catalog.ts --project aichat-a7bbe
# 2. Aplicar.
node functions/scripts/update-basic-tier-catalog.ts --apply --project aichat-a7bbe
# 3. Conferir: a simulação de novo responde "nada a gravar".
node functions/scripts/update-basic-tier-catalog.ts --project aichat-a7bbe
```

O `models/gpt-4-1-mini` fica no banco sem plano que o use: o envio o recusa com
`403 MODEL_NOT_IN_PLAN`, e a `sincronizarModelos` o oculta quando ele sair da
OpenRouter.

### Ícones das marcas

Os logos monocromáticos de Claude, OpenAI (GPT) e Gemini vêm do pacote
[`@lobehub/icons-static-svg`](https://www.npmjs.com/package/@lobehub/icons-static-svg)
1.107.0 (projeto [lobehub/lobe-icons](https://github.com/lobehub/lobe-icons)),
sob licença **MIT** (Copyright (c) 2023 LobeHub). O traço foi copiado para
`web/src/app/features/chat/brand-icon/brand-icons.ts`, sem dependência no
`package.json` nem chamada externa, e o aviso da licença está em
`web/src/app/features/chat/brand-icon/LICENSE-lobe-icons.txt`. Os SVGs usam
`currentColor` (temas claro e escuro) e ficam com `aria-hidden="true"`: o nome
acessível é o nome da marca. As marcas pertencem aos seus titulares.

### Sincronização do catálogo (`sincronizarModelos`)

Função agendada (#86) que roda todo dia às **03:00 de Brasília**
(`America/Sao_Paulo`), uma instância por vez, com prazo de 120 s (as duas
consultas de até 30 s cada rodam em sequência antes do lote), e lê o `GET /api/v1/models` e,
desde a #125, o `GET /api/v1/endpoints/zdr` da OpenRouter (ambos públicos, sem
chave). Código em `functions/src/catalog/sync.ts`,
`functions/src/openrouter/models.ts` e `functions/src/openrouter/zdr.ts`.

- **Só modelos curados.** Sincroniza os documentos `models/{id}` que já
  existem, casados pelo `openrouterId`. Não cria modelo: os slugs da OpenRouter
  fora da curadoria só aparecem no log `catalog.sync_uncurated_models`. Para
  liberar um modelo novo, crie o documento à mão com `openrouterId`, `name`,
  `tier` e os preços (a próxima execução corrige preço, contexto e
  modalidades). Documento sem `openrouterId` (ou com ele vazio) é rascunho:
  é ignorado e nunca ocultado.
- **Campos sincronizados:** `promptNanoUsdPerMTokens` e
  `completionNanoUsdPerMTokens` (`pricing.prompt`/`completion` × 1 milhão),
  `contextTokens` (`context_length`), `inputModalities`
  (`architecture.input_modalities`), `imageNanoUsdPerImage` (`pricing.image`;
  o campo é removido quando o preço some ou é `0`), `outputModalities`
  (`architecture.output_modalities`) e `imageOutputNanoUsdPerMTokens`
  (`pricing.image_output` × 1 milhão; removido quando some ou é `0`, #126). A conversão USD → nano-USD
  é feita sobre a string decimal, em inteiros, com arredondamento para cima
  (`decimalUsdToNanoUsd` em `billing/conversion.ts`): o preço gravado nunca
  fica abaixo do da OpenRouter.
- **Campos editoriais preservados:** `name`, `tier`, `overrides`, o `hidden`
  manual e qualquer outro campo fora da lista acima. A faixa não é derivada do
  preço: muda só à mão.
- **Modelo que sai da OpenRouter** fica `hidden: true` com
  `hiddenBySync: true`; quando volta, a sincronização tira os dois campos e ele
  reaparece. Um `hidden: true` sem `hiddenBySync` é manual e nunca é desfeito.
  Para ocultar à mão um modelo que a sincronização ocultou, apague o
  `hiddenBySync` e mantenha `hidden: true`.
- **Modelo sem endpoint ZDR** (#125): o envio exige `provider.zdr: true`, e a
  OpenRouter responde 404 a modelo sem endpoint ZDR (o chat devolvia
  `503 MODEL_UNAVAILABLE`). Modelo curado presente no catálogo, mas fora da
  lista de `GET /api/v1/endpoints/zdr`, fica `hidden: true` com `hiddenBySync: true`
  (log `catalog.sync_without_zdr` com os ids), e volta sozinho quando ganha um
  endpoint ZDR. Vale a presença na lista, não o `status` de saúde do endpoint:
  instabilidade passageira não tira o modelo do seletor.
- **Falha na lista de ZDR** (rede, prazo, HTTP fora de 2xx, lista vazia ou
  sem nenhum curado) não derruba a sincronização: preço, contexto e
  modalidades seguem atualizados e o modelo que sai da OpenRouter continua
  sendo ocultado, mas nenhum `hidden` muda por ZDR, nem para ocultar nem para
  reexibir, até a próxima execução. Registra `catalog.sync_zdr_failed` (erro)
  com o motivo e o resumo traz `zdr: 'unavailable'`. Ocultar tudo derrubaria o
  chat por uma falha da OpenRouter; mostrar tudo reexibiria modelo sem ZDR. O
  envio continua falhando fechado de qualquer forma, porque o `zdr: true` vai
  em toda requisição.
- **Plano com modelo ocultado:** a marca some do seletor desse plano (aviso
  `catalog.plan_model_unavailable`), os modelos dos planos inferiores na mesma
  marca continuam, e o envio direto com o id oculto responde
  `503 MODEL_UNAVAILABLE` sem reservar saldo. Nada troca o modelo do plano sozinho:
  a operação aponta `plans/{planId}.models.<marca>` para outro modelo.
- **Alerta de preço (#134):** o preço novo entra sozinho, na alta e na queda.
  Quando algum preço do modelo (entrada, saída, imagem de entrada ou saída de
  imagem) varia **mais de 20%** em relação ao gravado, a sincronização registra
  um aviso `catalog.sync_price_alert` por modelo, com `modelId`, `openrouterId`,
  `thresholdPercent` e, em `prices`, cada preço que passou do percentual
  (`field`, `previousNanoUsd`, `nextNanoUsd` e `changePercent`; `null` quando o
  antigo era `0`). Só sai depois da gravação. Preço ausente de um dos lados não
  é zero e não alerta. Já o `0` explícito alerta nas duas direções: nos
  preços de imagem ele não vira preço gravado, e a sincronização guarda o nome do
  campo em `zeroPriceFields` para reconhecer a volta a um valor positivo (vale a
  partir da primeira execução que vir o `0`). Preço que não é inteiro de nano-USD
  maior ou igual a zero (negativo, NaN, fracionário) não gera percentual: registra
  `catalog.sync_invalid_price` com o modelo, o campo e o lado (`previous` ou
  `next`), e o preço da OpenRouter corrige o gravado. A comparação é com a execução anterior: altas pequenas em
  dias seguidos não somam. Para mudar o percentual sem deploy, crie
  `config/catalog` com `priceAlertPercent` (inteiro maior que zero); valor
  inválido registra `catalog.config_default` e vale o padrão.
- **Revisão depois do alerta:** confira o preço na página do modelo na
  OpenRouter, o custo por mensagem no seletor e os `overrides` do documento (a
  sincronização não os atualiza). Se o modelo ficou caro demais para o plano,
  aponte `plans/{planId}.models.<marca>` para outro. A regra de repasse está no
  bloco 8 de `docs/regras-de-negocio-chat-ia.md`.
- **Item inválido** da OpenRouter (ex.: preço `-1` dos roteadores, contexto
  ausente) é ignorado com aviso `openrouter.models_invalid_item`; se for de um
  modelo curado, o documento fica intacto (`catalog.sync_invalid_model`), sem
  ser ocultado.
- **Falha não grava nada.** Timeout (30 s), HTTP fora de 2xx, rede, payload
  inválido (inclusive quando todos os curados vêm inválidos:
  `invalid_payload`) ou resposta sem nenhum dos modelos curados
  (`missing_curated`) mantêm o catálogo como
  está e registram `catalog.sync_failed` com o motivo. A função então lança,
  e o Cloud Scheduler tenta de novo até 3 vezes, com pelo menos 10 minutos
  entre as tentativas; depois disso, fica para o dia seguinte.
- **Escrita em lote único**, só depois de validar tudo, com precondição de
  `updateTime` por documento: se alguém editar um modelo durante a execução,
  o lote inteiro é recusado (`write_conflict`) e nada muda; outro erro do
  Firestore vira `write_failed`, com o código gRPC no log. Documento sem
  mudança não é regravado. O resumo vai em `catalog.sync_done` (atualizados,
  ocultados, reexibidos, sem mudança, inválidos, fora da curadoria e o estado
  da checagem de ZDR).
- **Rodar à mão:** `gcloud scheduler jobs run firebase-schedule-sincronizarModelos-us-central1 --location us-central1 --project aichat-a7bbe`
  (ou "Forçar execução" no console do Cloud Scheduler).

### Geração de imagem (#126)

O botão "Gerar imagem" do chat usa o modelo `models/gemini-3-1-flash-lite-image`
(`google/gemini-3.1-flash-lite-image`) em todos os planos, pela
`POST /api/v1/images` da OpenRouter, com `zdr: true` e
`data_collection: 'deny'` (o único provedor ZDR é o Google Vertex). Só a
descrição atual vai ao modelo, em 1:1 e 1K. Código em
`functions/src/chat/generate-image.ts` e `functions/src/openrouter/images.ts`.

- **Rotas:** `POST /images` (chat novo) e `POST /conversations/:id/images`,
  com SSE `start` e depois `done` (com `image.attachmentId`) ou `error`; a
  imagem sai só por `GET /conversations/:id/images/:aid`, autenticada.
- **Storage:** a imagem validada (PNG, JPEG ou WebP pela assinatura, até
  4 MB) fica no bucket padrão em
  `users/{uid}/conversations/{id}/images/{attId}`, como anexo da resposta. As
  regras negam todo acesso do cliente; excluir a conversa ou a conta apaga o
  prefixo.
- **Custo:** reserva de pior caso só com a descrição e 2.048 tokens de
  imagem, acerto pelo `usage.cost`. Bloqueio do provedor ou resposta sem
  imagem estorna tudo.
- **Free:** 5 imagens grátis por dia (`FREE_IMAGES_PER_DAY`, #151; renovam à
  meia-noite de São Paulo, fora da franquia de texto, registradas em
  `imageQuotas/{uid}`, um pedido por `requestId` em `holds`), sem limite por
  conversa; da 6ª em diante no dia, cobra o custo real. O `GET /catalog`
  devolve quantas restam em `imageGeneration.dailyFree` (`null` nos planos
  pagos e na pausa do nível 1).
- **Intenção pelo prompt (#152):** o navegador lê o texto
  (`detectImageIntent`, `shared/src/image-intent.ts`): pedido claro liga o
  chip, ambíguo grava um cartão de desambiguação na conversa por
  `POST /image-intents` (chat novo) ou `POST /conversations/:id/image-intents`
  (sem custo; `functions/src/chat/image-intents.ts`). A escolha manda o
  `intentId` no envio de texto ou na geração, que marcam o cartão na mesma
  transação da mensagem; outra mensagem o descarta.
- **Preço:** a `sincronizarModelos` grava o `imageOutputNanoUsdPerMTokens`
  do documento, que precisa existir antes (criado à mão, como os demais).

## Testar

```sh
npm test                 # todos os workspaces
npm test -w web          # Angular com Vitest + jsdom (sem navegador)
npm run test:layout -w web  # estouro horizontal em Chromium headless (320, 359, 360 e 1440 px)
npm test -w functions    # Vitest + supertest sob os emuladores do Firestore, do Auth e do Storage
npm test -w shared       # Vitest
```

Na primeira vez, o `test:layout` precisa do Chromium do Playwright:
`npm exec -w web -- playwright install --only-shell chromium` (no Linux, acrescente
`--with-deps` se faltarem bibliotecas do sistema). Ele roda só os
`*.layout.spec.ts`, com dados simulados, e fica fora do `npm test`.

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

## CI/CD

Um workflow só, [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml)
(**CI/CD** na aba Actions). Em PR e em push na `main`:

```text
Calcular versão ──────┐
Auditar dependências ─┼─> Build and Test API ─┬─> Criar tag da versão ─> Deploy to Firebase
Lint ─────────────────┘   Build and Test Web ─┘   (só push na main)       (só push na main,
                                                                            aprovação do dono)
```

| Job                    | O que faz (cada etapa é um step nomeado)                                                           |
| ---------------------- | -------------------------------------------------------------------------------------------------- |
| `Calcular versão`      | calcula a versão SemVer do commit; em PR mostra a versão prevista no resumo, sem criar tag         |
| `Auditar dependências` | `npm audit --omit=dev --audit-level=critical`: lista os avisos e falha com vulnerabilidade crítica |
| `Lint`                 | instalar dependências, formatação, lint e tipos                                                    |
| `Build and Test API`   | testes do contrato (`shared`) e das Functions (com emuladores) e build das Functions               |
| `Build and Test Web`   | testes do web em jsdom, testes de layout em Chromium headless e build com a versão do run          |
| `Criar tag da versão`  | só em push na `main`: tag anotada `vX.Y.Z` no commit validado                                      |
| `Deploy to Firebase`   | só em push na `main`: espera a aprovação no environment `production` e publica o commit validado   |

- **PR** roda só a CI: a tag e o deploy aparecem como ignorados (skipped), e
  nenhum secret ou credencial de produção é usado. Push novo no PR cancela a CI
  antiga do mesmo PR.
- **Checks obrigatórios da `main`:** a branch protection deve exigir
  `Calcular versão`, `Auditar dependências`, `Lint`, `Build and Test API` e
  `Build and Test Web` (os nomes dos jobs). Se um job mudar de nome, a
  proteção precisa ser atualizada junto.
- **Merge, push na `main` ou CI verde não autorizam publicação.** O deploy
  depende (`needs`) de todos os jobs anteriores e só começa se todos terminarem
  com sucesso; falha ou cancelamento impedem o deploy. Depois disso ele fica
  parado no environment `production` até `viniciusks` aprovar. Nenhum passo do
  job roda antes da aprovação.
- **Título do PR (#117):** o workflow à parte
  [`.github/workflows/pr-title.yml`](.github/workflows/pr-title.yml) (**Título
  do PR**, job `Validar título do PR`) confere se o título está em
  `tipo(#N): descrição` (tipos `feat`, `fix`, `test`, `refactor`, `chore`,
  `docs`, `style`; `!` antes dos dois-pontos para breaking change), porque o
  squash merge usa o título como commit na `main` e a versão sai dele. Roda ao
  abrir, atualizar, reabrir e renomear o PR (`edited`); fica fora do `ci-cd.yml`
  para que renomear o PR não repita nem cancele os builds. Lê o título só pelo
  `env` do passo e não instala dependências. Para exigi-lo no merge, inclua
  `Validar título do PR` nos checks obrigatórios da `main`.
- O workflow nega permissões por padrão (`permissions: {}`) e cada job só lê o
  conteúdo do repositório, menos `Criar tag da versão` (`contents: write`, só
  para a tag). A credencial do Google Cloud só existe no job de deploy, depois
  da aprovação e das conferências.

### Versão

- A cada push na `main`, a versão parte da última tag `vX.Y.Z` alcançável
  pelo commit e dá um salto só, o maior entre os commits desde ela: `!` depois
  do tipo ou `BREAKING CHANGE:` no corpo sobem o major, `feat` sobe o minor, e
  `fix` e os demais tipos sobem o patch. Sem tag anterior, a primeira versão é
  `v1.0.0`. A lógica fica em `functions/src/ops/next-version.ts` (com teste) e
  roda por `node functions/scripts/next-version.ts`.
- A tag é criada pela API do GitHub depois dos builds e testes, antes e
  independente da aprovação do deploy: ela marca o que entrou na `main`. O job
  é serializado (`tag-main`) e falha com mensagem clara se a tag já existir em
  outro commit (duas execuções da `main` calcularam a mesma versão); nesse
  caso, **Re-run all jobs** na execução recalcula a versão a partir da tag nova.
  Se a tag já marca o mesmo commit (reexecução), nada muda.
- O web mostra a versão no rodapé do painel de conversas (`v1.2.3`). Ela entra
  no build (`ng build --define AI_CHAT_VERSION=...`), sem chamada em tempo de
  execução; fora do CI aparece `dev`. O deploy publica o build do mesmo run,
  então o site no ar mostra a versão da tag daquele commit.

## Deploy

O deploy no projeto Firebase `aichat-a7bbe` é o job `Deploy to Firebase` do
CI/CD. Ele só publica com a aprovação do dono na execução.

### Aprovar, rejeitar e reexecutar

1. Um push na `main` (o merge de um PR) inicia o CI/CD. Com a CI verde e a tag
   criada, o job `Deploy to Firebase` fica **Waiting** e o GitHub avisa os
   revisores do environment.
2. **Aprovar:** na execução, **Review deployments** > marcar `production` >
   **Approve and deploy**. Confira antes o commit e a versão da execução (no
   resumo do job `Calcular versão`).
3. **Rejeitar:** em **Review deployments**, **Reject**. O job termina sem rodar
   nenhum passo: nada é publicado e nenhuma credencial é usada. A tag continua
   marcando o commit na `main`. Sem resposta, o GitHub encerra a espera depois
   de 30 dias, também sem publicar.
4. **Reexecutar:**
   - falha num passo do deploy (ex.: índice demorou, API não respondeu): **Re-run
     failed jobs** na mesma execução. O job volta a pedir aprovação e publica o
     mesmo commit, com o build guardado por essa execução (os artefatos ficam
     30 dias). Se a `main` andou nesse meio-tempo, a reexecução é recusada como
     obsoleta (abaixo);
   - publicar a ponta da `main` depois de uma rejeição: **Re-run all jobs** na
     execução desse commit. Roda a CI inteira e o mesmo gate; a versão e a tag
     continuam as mesmas, e os builds novos substituem os artefatos da tentativa
     anterior (`overwrite: true`). Não há disparo manual à parte.

### O que é publicado

- **Exatamente o commit validado na execução**: o job faz checkout de
  `github.sha`, nunca da `main` móvel. O site sai do build que o job
  `Build and Test Web` gerou nessa execução (artefato `web-<sha>`, com a versão
  do run). O bundle das Functions é refeito do mesmo commit (o `predeploy` do
  `firebase.json` faz isso de qualquer forma) e comparado byte a byte com o do
  job `Build and Test API` (artefato `functions-<sha>`) antes da autenticação;
  se diferir, o deploy para. O resumo da execução registra versão e commit
  publicados.
- **Execução obsoleta não publica.** O primeiro passo confere se o commit da
  execução ainda é a ponta da `main`. Se outro commit entrou enquanto ela
  esperava aprovação, ela falha com a mensagem "Execução obsoleta", antes de
  qualquer credencial. Para publicar, aprove a execução do commit mais novo.
  Assim uma versão antiga nunca sobrescreve uma mais nova sem decisão
  explícita.
- **Um deploy por vez.** O job usa o grupo de concorrência `deploy-production`
  sem `cancel-in-progress`: deploy em andamento nunca é cancelado por push novo
  ou por CI de PR; o próximo espera. Se houver mais de uma execução esperando
  na fila do grupo, o GitHub pode cancelar a pendente mais antiga, que de todo
  modo seria recusada como obsoleta. Um push que chega depois da aprovação não
  interrompe o deploy já aprovado; ele gera a sua própria execução, que espera
  a aprovação dela.

### Ordem da publicação

Aprovado, o job confere a ponta da `main`, faz checkout do commit, instala as
dependências, confere o build da CI, autentica e publica, nesta ordem (a falha
de uma etapa barra as seguintes):

- `firestore:rules,firestore:indexes` (banco `(default)`): os índices
  compostos e os TTLs de `rateLimits`/`abuseSignals` do
  `firestore.indexes.json` são usados pelo código e precisam existir antes das
  Functions. Com `--non-interactive`, índices que não estão no arquivo não são
  apagados;
- espera dos índices: o deploy só pede a criação, e a construção é
  assíncrona. `functions/scripts/wait-firestore-indexes.ts` consulta a API do
  Firestore Admin a cada 15 s até todos os índices do arquivo ficarem `READY` e
  os TTLs `ACTIVE`. Falha com a lista do que faltou após 20 min, ou na hora em
  `NEEDS_REPAIR`. O token vem do `gcloud` e não é impresso;
- `storage` (#126): as regras do `storage.rules`, que negam toda leitura e
  escrita do cliente no bucket padrão (as imagens geradas só saem pela API).
  O bucket precisa existir antes (ver "Antes do primeiro deploy");
- as Functions do codebase `ai-chat`, filtradas por função desde a #111
  (`--only functions:ai-chat:<função>,…`, uma por exportação do
  `functions/src/index.ts`; ver [Cobrança pela Stripe](#cobrança-pela-stripe-10),
  "Troca para a `api`"), na região `us-central1` (pelo `setGlobalOptions`), com o `functions/.env.aichat-a7bbe` gerado logo
  antes a partir da variável `BILLING_ENABLE` (ver
  [Cobrança pela Stripe](#cobrança-pela-stripe-10));
- checkpoint da API: `GET /catalog` sem token precisa responder
  `401 UNAUTHENTICATED` (até 6 tentativas, a cada 20 s). Se falhar, o Hosting
  não é publicado;
- `hosting:javi-chat`, por último, porque o site aponta para a API. O site
  antigo `ai-chat-javi` não recebe mais deploy; os passos manuais da troca estão
  em [docs/operacao-renomeacao-javi-chat.md](docs/operacao-renomeacao-javi-chat.md).

A Firebase CLI é a do `package-lock.json` (`npx --no-install firebase`), com
`--project aichat-a7bbe --non-interactive`. O último passo (`if: always()`)
confere que o arquivo da credencial foi apagado, também em falha ou
cancelamento. As invariantes do pipeline (PR sem deploy, `needs`, environment,
concorrência, ordem dos passos, secret só na autenticação) são conferidas pelo
teste `functions/src/ops/cicd-workflow.spec.ts`.

### Antes do primeiro deploy

- **Secret do repositório `FIREBASE_AICHAT_SA_KEY`**: o JSON da service account
  de deploy do `aichat-a7bbe`. O workflow a entrega à
  `google-github-actions/auth`, que grava a chave num arquivo temporário do
  runner, exporta `GOOGLE_APPLICATION_CREDENTIALS` e apaga o arquivo no fim; um
  passo final (`if: always()`) confere a remoção. A chave nunca é impressa.
- **Variável do repositório `BILLING_ENABLE`** (opcional, não é segredo): só
  `true` liga a cobrança no deploy; ausente, desliga (ver
  [Cobrança pela Stripe](#cobrança-pela-stripe-10)).
- **Bucket padrão do Firebase Storage** (#126): ativado no console
  (Storage → Começar), com a conta de serviço das Functions com acesso de
  leitura e escrita aos objetos dele (`roles/storage.objectAdmin` no bucket).
  Sem ele, o passo das regras do Storage falha e o deploy para.
- **Segredos das Functions no Secret Manager** do `aichat-a7bbe`, declarados com
  `defineSecret`: `OPENROUTER_API_KEY`, `OPENROUTER_SAFETY_API_KEY` (chave
  dedicada do classificador, com limite de US$ 10/dia na OpenRouter),
  `IP_HASH_SECRET`, `STRIPE_SECRET_KEY` e `STRIPE_WEBHOOK_SECRET` (#10; ver
  [Cobrança pela Stripe](#cobrança-pela-stripe-10)). Sem eles o deploy das
  Functions falha.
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
  | `roles/firebasehosting.admin`             | criar versão e release do site `javi-chat`; não há papel menor que publique                                             |
  | `roles/firebaserules.admin`               | criar o ruleset e o release das `firestore.rules`                                                                       |
  | `roles/datastore.indexAdmin`              | criar índices e TTLs e ler o estado deles na espera                                                                     |
  | `roles/cloudfunctions.developer`          | criar e atualizar as funções e enviar o código                                                                          |
  | `roles/run.developer`                     | a CLI lê os serviços do Cloud Run, ajusta concorrência/CPU e lê o IAM do invoker                                        |
  | `roles/iam.serviceAccountUser`            | só na conta de runtime (`…-compute@developer.gserviceaccount.com`), não no projeto: publicar funções que rodam como ela |
  | `roles/cloudscheduler.admin`              | criar e atualizar os jobs das duas `onSchedule`; não há papel predefinido menor que escreva jobs                        |
  | `roles/secretmanager.viewer`              | conferir que `OPENROUTER_API_KEY` e `IP_HASH_SECRET` existem, fixar a versão e ler o IAM do segredo; não lê o valor     |
  | `roles/artifactregistry.reader`           | só no repositório `gcf-artifacts` em `us-central1`: a CLI lê a política de limpeza                                      |
  | `roles/serviceusage.serviceUsageConsumer` | a CLI confere se as APIs estão ativas (não ativa nada)                                                                  |

  **Só no primeiro deploy de cada função HTTPS nova** (a `chatApi` e, na #10,
  a `stripeWebhook`; na #111, a `api`): a CLI recusa publicar função HTTPS nova sem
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

# Opções para as pendências do bloco 3: `max_tokens`, contexto, anexos e cota do Free (issue #9)

Material de apoio para as quatro pendências do bloco 3 de
[`regras-de-negocio-chat-ia.md`](regras-de-negocio-chat-ia.md). Cada item traz
2 ou 3 opções com valores por plano, custo de inferência no pior caso,
conferência contra a meta de 35% a 40% do preço, impacto no abuso e no contexto
enviado ao modelo, prós e contras, e uma **recomendação**.

**Decidido pelo Vinicius em 03/12/2026** (ver [Decisões](#decisões)): `max_tokens`
na opção B, contexto na opção A (no Plus, 16 mil em vez dos 32 mil
recomendados), anexos na opção A e cota do Free na opção B. As opções não
escolhidas ficam abaixo como registro. O que o código da #9 ainda precisa
ajustar está em [Pendências de código](#pendências-de-código).

O que já está decidido e **não muda** aqui: preços (Free R$ 0, Plus R$ 29,90,
Pro R$ 89,90), faixas por plano (Free no Básico, Plus no Básico e no Padrão,
Pro nas quatro), raciocínio só em Avançado e Premium, franquia diária no Free e
mensal nos pagos, sem acúmulo, e o fator de 2857 pontos/USD.

## Base usada (e o que falta)

Fontes lidas: o documento de regras inteiro, o
[ADR 0001](adr/0001-stack-e-arquitetura.md),
[`opcoes-bloco-2-franquia.md`](opcoes-bloco-2-franquia.md),
[`opcoes-bloco-3-planos.md`](opcoes-bloco-3-planos.md),
[`opcoes-bloco-6-abuso-e-limites.md`](opcoes-bloco-6-abuso-e-limites.md), o
[spike da OpenRouter](spikes/openrouter.md), as issues #3 e #9 e o código de
`functions/src` na `main` (commit `5fe21ee`).

| Dado | Valor | Fonte |
| --- | --- | --- |
| Mensagem típica (1.000 tokens de entrada + 500 de saída), mediana por faixa | Básico 350 µUSD, Padrão 2.350, Avançado 8.000, Premium 35.000 | spike #3 |
| Teto de cada faixa por mensagem típica | Básico ≤ 1.000 µUSD; Padrão ≤ 5.000; Avançado ≤ 20.000; Premium > 20.000 (até 120.000 no GPT-5.5 Pro) | spike #3 |
| Preço por token do GPT-6.2 Astra (Premium) | 8 µUSD de entrada, 40 µUSD de saída | spike #3 (medido) |
| Truncamento de contexto | a OpenRouter **não trunca**: contexto acima do modelo dá `400` antes do stream, sem custo | spike #3 (medido) |
| `max_tokens` | a resposta para no teto; a cobrança é pelo gerado; o teto **inclui raciocínio** | spike #3 (medido) |
| Verba de inferência por mês (40% do líquido) | Plus ≈ US$ 1,88; Pro ≈ US$ 5,66 | bloco 3 (decidido) |
| Fator pontos/USD | 2857 (1 ponto ≈ 350 µUSD, uma mensagem típica do Básico) | bloco 1 (decidido na #7) |
| Assinante que zerou a franquia | recebe a cota diária do Free, só para modelos do Free | bloco 2 (decidido) |
| Saldo de franquia negativo | perdoado na renovação; limitado pela reserva do pior caso | bloco 2 (decidido) |
| Resposta vazia por raciocínio | estornada; o custo fica com a margem | bloco 1 (decidido) |
| Anexos | **fora do MVP** até o bloco 7 ser decidido | ADR 0001 |
| Custo do SMS de verificação do Free | ≈ US$ 0,02 a 0,12 por cadastro | bloco 6 |

### Premissas da conta

- **Câmbio e taxa:** R$ = US$ × 5,40 ÷ 0,945 (câmbio do bloco 3 com os 5,5% da
  OpenRouter embutidos). Os blocos 2, 3 e 6 citam o Free no teto como R$ 1,70;
  com a taxa da OpenRouter incluída, o mesmo US$ 0,32 vira **R$ 1,80**.
- **Meta:** "% do preço" = custo de inferência em R$ ÷ preço do plano. A verba
  decidida dá **35,9% no Plus** (R$ 10,74) e **36,0% no Pro** (R$ 32,34),
  dentro da meta de 35% a 40%.
- **Mês de 30 dias** para a cota diária do Free.

### Estimativas deste documento

O spike não mediu mensagem no teto de contexto nem de `max_tokens`. As contas
de pior caso por mensagem são **estimativas** feitas assim (mesmo método do
bloco 6):

| Caso | Preço por token (entrada / saída) | Como foi estimado |
| --- | --- | --- |
| Básico, teto da faixa | 0,33 / 1,33 µUSD | teto de 1.000 µUSD por mensagem típica, saída 4× mais cara que a entrada |
| Básico, mediana | 0,12 / 0,47 µUSD | mediana de 350 µUSD, mesma razão de 4× |
| Padrão, teto da faixa | 1,67 / 6,67 µUSD | teto de 5.000 µUSD, razão de 4× |
| Padrão, mediana | 0,78 / 3,13 µUSD | mediana de 2.350 µUSD, razão de 4× |
| Premium, GPT-6.2 Astra | 8 / 40 µUSD | **medido** no spike |
| Premium, GPT-5.5 Pro | ≈ 34 / ≈ 171 µUSD | 120.000 µUSD por mensagem típica, razão de 5× (a do Astra) |

Tokens de imagem e de PDF, preço de OCR de PDF e preço do Cloud Storage
(item 3) também são estimativas, marcadas no texto, e precisam ser conferidos
nas páginas oficiais antes de virar decisão.

### O pior caso do mês é a franquia, não o `max_tokens` nem o contexto

Toda mensagem reserva o pior caso antes de chamar a OpenRouter e é cobrada pelo
custo real (bloco 1). Por isso, **o custo de inferência de um usuário num mês
não passa de**:

1. a franquia do plano (Plus US$ 1,88; Pro US$ 5,66; Free 30 × cota diária);
2. mais a cota diária do Free, se o assinante zerar a franquia (bloco 2);
3. mais o saldo negativo perdoado, que só existe quando o custo real passa da
   reserva (erro na estimativa de tokens de entrada), e é pequeno.

`max_tokens`, contexto e anexos **não mudam esse teto**. Eles mudam:

- **quanto uma mensagem só pode custar** (e quanto da franquia ela come);
- **quantas mensagens a franquia compra**;
- **o tamanho da reserva**: com saldo baixo, uma reserva grande recusa o envio
  (`402 INSUFFICIENT_BALANCE`) mesmo que a resposta real fosse barata;
- **o orçamento em voo da OpenRouter**, que estima cada pedido como entrada +
  `max_tokens` e é dividido por todos os usuários da chave única (spike #3).

A única pendência que mexe no teto mensal é a **cota do Free** (item 4), por
causa do item 2 da lista acima.

---

## Pendências de código

Conferido em 03/12/2026 contra a branch `issue-9` (PR #33, commit `b9edee0`),
o único código da #9: a `main` (`5fe21ee`) ainda não lê `plans/{id}`. Os
caminhos abaixo são da `issue-9`.

O chat lê `plans/{planId}` em `readPlan`
(`functions/src/catalog/catalog.ts:44-51`), validado pelo `planSchema`
(`catalog.ts:15-21`). Documento ausente ou inválido falha fechado com
`503 PLAN_UNAVAILABLE` (`functions/src/errors.ts:191-194`): **não há valor
padrão no código** para nenhum campo do plano. Os documentos de produção são
criados na operação; o seed do emulador (`functions/src/testing/seed-emulator.ts`)
é só para desenvolvimento.

| Campo | O código lê? | Nome, onde e padrão | Seed do emulador | Ajuste para bater com a decisão |
| --- | --- | --- | --- | --- |
| `maxTokens` | sim | `maxTokens` inteiro > 0 (`catalog.ts:16`); vai à OpenRouter como `max_tokens` (`functions/src/openrouter/chat.ts:39`, via `send-message.ts:208`) e à reserva por `worstCaseNanoUsd` (`send-message.ts:189`, `90`). Sem padrão | Free 512, Plus 1.024, Pro 4.096 (`seed-emulator.ts:16, 22, 28`) | seed para 1.024 / 2.048 / 8.192; produção com os mesmos valores |
| `contextTokens` | sim | `contextTokens` inteiro > 0 (`catalog.ts:17`); efetivo = `min(plano, modelo)` (`functions/src/chat/catalog-response.ts:6-8`); acima dele, `400 CONTEXT_TOO_LONG` (`send-message.ts:62-64`, `181`); aviso de conversa longa a 50% (`shared/src/chat.ts:57-60`). Sem padrão | Free 8.000, Plus 32.000, Pro 128.000 (`seed-emulator.ts:17, 23, 29`) | seed para 4.000 / 16.000 / 64.000; produção com os mesmos valores |
| `attachments.*` | **não** | não existe no `planSchema`; o `z.object` descarta o campo sem erro, e o chat só aceita texto | ausente | nada a fazer no MVP (anexos fora). Opcional: gravar `attachments.maxPerMessage: 0` no documento de produção, sem ler no código, para o bloco 7 ligar depois |
| `allowanceNanoUsd` (cota do Free e franquia dos pagos) | sim | `allowanceNanoUsd` inteiro ≥ 0 (`catalog.ts:19`), repassado a `creditAllowance` por `ensureAllowance` (`functions/src/chat/allowance.ts:18-22`). Sem padrão | Free 10.500.000, Plus 1.880.000.000, Pro 5.660.000.000 (`seed-emulator.ts:18, 24, 30`) | ver a nota sobre os 30 pontos exatos abaixo; os pagos já batem com o bloco 3 |
| `allowancePeriod` | **não** | não existe; o período sai do `planId` em `allowancePeriodId` (`functions/src/billing/period.ts:15-17`): `free` → diário `AAAA-MM-DD`, pagos → mensal `AAAA-MM`, em `America/Sao_Paulo` | ausente | nenhum: o comportamento já segue o bloco 2. O campo só seria preciso se um plano mudar de período sem deploy |
| `tiers` | sim | `tiers`, lista de faixas com ao menos 1 (`catalog.ts:20`); recusa com `403 MODEL_NOT_IN_PLAN` (`send-message.ts:176`) | Free `basic`; Plus `basic`, `standard`; Pro as quatro | nenhum (bloco 3 já decidido) |
| `planId` (em `users/{uid}`) | sim | `planIdOf` (`functions/src/abuse/rate-limit-config.ts:61-68`) e `readPlanId` (`:71-73`); **padrão `free`** quando ausente ou inválido (com `logger.warn`) | `users/{uid}.planId` nos testes (`functions/src/testing/chat.ts:47-50`) | nenhum |

### O que o código da #9 precisa ajustar

1. **Seed do emulador** (`functions/src/testing/seed-emulator.ts:14-32`): trocar
   `maxTokens` e `contextTokens` pelos valores decididos (Free 1.024 / 4.000,
   Plus 2.048 / 16.000, Pro 8.192 / 64.000) e o comentário das linhas 5-6, que
   ainda diz "ainda não decidida".
2. **Comentário do `planSchema`** (`functions/src/catalog/catalog.ts:11-14`): diz
   que os valores "ainda estão pendentes"; passa a apontar para a decisão do
   bloco 3 (os valores continuam fora do código).
3. **Cota do Free em pontos exatos:** com o fator 2857, `allowanceNanoUsd`
   10.500.000 vira 29,9985 pontos (29.998.500 micropontos, por
   `nanoUsdToMicropoints`). Para 30 pontos exatos, o documento `plans/free`
   precisa de **10.500.525** nano-USD (`ceil(10.500.525 × 2857 ÷ 1000)` =
   30.000.000 micropontos). Escolha de operação, não de código; se o fator
   mudar, o valor muda junto.
4. **Cota do Free para o assinante que zerou a franquia** (bloco 2): não existe
   na `issue-9`. `ensureAllowance` credita só a franquia do próprio plano, e
   não há caminho que dê ao Plus ou Pro zerado a cota diária do Free restrita
   aos modelos do Free. É a regra que leva o Plus a 41,9% do preço no pior
   caso; enquanto não existir, o pior caso real dos pagos é só a franquia
   (35,9% e 36,0%). Fica para a #9 ou para uma issue própria.
5. **Documentos de produção** `plans/free`, `plans/plus` e `plans/pro` (operação,
   sem seed no código), com `maxTokens`, `contextTokens`, `allowanceNanoUsd` e
   `tiers` decididos; sem eles o chat responde `503 PLAN_UNAVAILABLE`.
6. **Conflito de merge esperado:** a `issue-9` também edita a linha
   **Pendente** do bloco 3 em `regras-de-negocio-chat-ia.md` (acrescenta a
   decisão do custo indicativo logo acima). Quem mergear depois resolve
   mantendo as duas partes.

`attachments.*` e `allowancePeriod` ficam fora do `planSchema` por decisão: o
primeiro porque anexos estão fora do MVP, o segundo porque o período já sai
do `planId`.

---

## 3.5 `max_tokens` da resposta por plano

Custo da saída de uma mensagem no teto de `max_tokens`, no modelo mais caro que
o plano acessa (estimativas da tabela de preços acima):

### Opção A: enxuta (a proposta do `opcoes-bloco-3-planos.md`)

| Plano | `maxTokens` | Pior saída (estimativa) | % da franquia |
| --- | --- | --- | --- |
| Free | 512 | 683 µUSD (teto do Básico) | 6,5% da cota diária de 30 pontos |
| Plus | 1.024 | 6.827 µUSD (teto do Padrão) | 0,36% do mês |
| Pro | 4.096 | Astra 163.840 µUSD; GPT-5.5 Pro ≈ 702.000 | 2,9%; ≈ 12,4% do mês |

- **Custo no pior caso por mês:** igual à franquia (Plus US$ 1,88, Pro
  US$ 5,66); **35,9% e 36,0% do preço**, dentro da meta.
- **Abuso:** o menor gasto por mensagem; o Pro gasta a franquia em ≈ 8
  mensagens de saída máxima no GPT-5.5 Pro. Reserva pequena, pouco `402` com
  saldo baixo.
- **Contexto:** a saída entra no histórico; respostas curtas deixam mais
  espaço para turnos.
- **Prós:** a reserva mais barata; menor exposição ao orçamento em voo da
  OpenRouter.
- **Contras:** 512 tokens dão ≈ 350 a 400 palavras: respostas longas no Free
  saem cortadas (`finish_reason: "length"`). No Pro, 4.096 é apertado para
  raciocínio: o spike viu o DeepSeek V4 Flash gastar 64 tokens só raciocinando
  num "olá"; em perguntas difíceis, o raciocínio pode comer o teto, e a
  resposta vazia é **estornada** (o custo fica com a margem).

### Opção B: intermediária (escolhida)

| Plano | `maxTokens` | Pior saída (estimativa) | % da franquia |
| --- | --- | --- | --- |
| Free | 1.024 | 1.365 µUSD | 13% da cota diária de 30 pontos |
| Plus | 2.048 | 13.653 µUSD | 0,73% do mês |
| Pro | 8.192 | Astra 327.680 µUSD; GPT-5.5 Pro ≈ 1.404.000 | 5,8%; ≈ 24,8% do mês |

- **Custo no pior caso por mês:** igual à franquia; 35,9% e 36,0% do preço.
- **Abuso:** uma mensagem do Pro no GPT-5.5 Pro pode comer ≈ 1/4 da franquia
  (precisa do teto por mensagem do bloco 1, ainda sem valor). No Free, a cota
  continua sendo o limite: ≈ 7 respostas máximas por dia no teto do Básico.
- **Contexto:** respostas maiores enchem o histórico mais rápido; o limite de
  contexto (item 3.6) trunca antes.
- **Prós:** 1.024 tokens no Free cobrem uma resposta típica completa (a
  mensagem típica do spike tem 500 de saída); 2.048 no Plus cobre código e
  textos longos; 8.192 no Pro dá folga ao raciocínio e reduz o estorno de
  resposta vazia.
- **Contras:** reserva 2× maior que a A: com saldo baixo, o `402` aparece
  antes; o GPT-5.5 Pro fica caro por mensagem.

### Opção C: generosa no Pro

| Plano | `maxTokens` | Pior saída (estimativa) | % da franquia |
| --- | --- | --- | --- |
| Free | 1.024 | 1.365 µUSD | 13% da cota diária |
| Plus | 4.096 | 27.307 µUSD | 1,45% do mês |
| Pro | 16.384 | Astra 655.360 µUSD; GPT-5.5 Pro ≈ 2.809.000 | 11,6%; ≈ 49,6% do mês |

- **Custo no pior caso por mês:** igual à franquia; 35,9% e 36,0% do preço.
- **Abuso:** uma mensagem do Pro no GPT-5.5 Pro pode comer **metade** da
  franquia; sem teto por mensagem, é a pior experiência ("uma pergunta acabou
  com meu mês").
- **Contexto:** respostas de 16 mil tokens ocupam boa parte de um contexto de
  64 mil.
- **Prós:** quase nunca corta raciocínio nem resposta longa; competitivo com
  os concorrentes no Pro.
- **Contras:** a maior reserva; maior pressão no orçamento em voo da chave
  única; depende do teto por mensagem para não esvaziar a franquia.

### Recomendação: B (Free 1.024, Plus 2.048, Pro 8.192)

O `max_tokens` não muda o custo do mês (a franquia limita), então o critério é
experiência contra tamanho da reserva. A opção A corta respostas comuns no
Free e expõe o Pro a respostas vazias de raciocínio, que viram custo da margem.
A C só vale com o teto por mensagem do bloco 1 definido. B dobra a A, mantém a
pior saída do Pro abaixo de 6% da franquia nos modelos medidos e deixa o
GPT-5.5 Pro como caso a tratar no teto por mensagem. Um `maxTokens` por faixa
(em vez de por plano) fica como evolução, se o Pro precisar de mais folga só
no raciocínio.

**Decisão:** opção B, igual à recomendação: Free 1.024, Plus 2.048, Pro 8.192.

---

## 3.6 Limite de contexto por plano

Contexto = tudo o que o app manda ao modelo em uma mensagem: prompt de
sistema, histórico da conversa e a mensagem nova (e, no futuro, anexos). Acima
do limite, o app trunca as mensagens mais antigas (o bloco 1 prevê truncamento
ou resumo; o resumo é uma chamada a mais e fica fora destas opções). O limite
efetivo é `min(limite do plano, contexto do modelo)`, porque a OpenRouter
devolve `400` em vez de truncar (spike #3).

Custo de uma mensagem com o contexto **cheio**, já com o `max_tokens` da
recomendação B (Free 1.024, Plus 2.048, Pro 8.192), em estimativa:

### Opção A: enxuta (Free 4 mil, Plus 16 mil, Pro 64 mil tokens) (escolhida)

| Plano | Mensagem com contexto cheio | Na franquia |
| --- | --- | --- |
| Free | 2.699 µUSD (teto do Básico); 945 (mediana) | ≈ 4 (teto) a 11 (mediana) mensagens por dia |
| Plus | 40.320 µUSD (teto do Padrão); 18.950 (mediana) | 2,1% do mês; ≈ 47 a 99 mensagens |
| Pro | Astra 839.680 µUSD; GPT-5.5 Pro ≈ 3.599.000 | 14,8%; ≈ 63,6% do mês |

- **Custo no pior caso por mês:** a franquia; 35,9% e 36,0% do preço.
- **Abuso:** a menor mensagem cara; no Pro, o GPT-5.5 Pro ainda come quase
  2/3 da franquia numa mensagem.
- **Contexto enviado:** 4 mil tokens ≈ 3.000 palavras ≈ 6 a 8 turnos no Free;
  16 mil ≈ 25 a 30 turnos no Plus; 64 mil cabe uma conversa longa inteira.
- **Prós:** a cota do Free rende mais mensagens; conversas longas no Plus
  custam menos por mensagem.
- **Contras:** o modelo "esquece" o começo da conversa mais cedo; 64 mil no Pro
  fica abaixo do que muitos modelos do Premium aceitam (128 mil ou mais).

### Opção B: a proposta do `opcoes-bloco-3-planos.md` (Free 8 mil, Plus 32 mil, Pro 128 mil)

| Plano | Mensagem com contexto cheio | Na franquia |
| --- | --- | --- |
| Free | 4.032 µUSD (teto); 1.411 (mediana) | ≈ 3 a 7 mensagens por dia |
| Plus | 66.987 µUSD (teto); 31.484 (mediana) | 3,6% do mês; ≈ 28 a 60 mensagens |
| Pro | Astra 1.351.680 µUSD; GPT-5.5 Pro ≈ 5.793.000 | 23,9%; **≈ 102% do mês** |

- **Custo no pior caso por mês:** a franquia; 35,9% e 36,0% do preço. No
  GPT-5.5 Pro, a reserva de uma mensagem passa da franquia inteira: a reserva
  recusa (`402`) e oferece modelo mais barato, então não há gasto acima da
  franquia, mas o modelo fica inutilizável com contexto cheio.
- **Abuso:** igual à A no total do mês; por mensagem, o Pro come ≈ 1/4 da
  franquia no Astra.
- **Contexto enviado:** 8 mil ≈ 12 a 15 turnos no Free; 32 mil cobre a maior
  parte das conversas do Plus; 128 mil é o contexto de boa parte do Premium.
- **Prós:** é o número que os blocos 3 e 6 já usaram nas contas; boa memória
  da conversa.
- **Contras:** no Free, uma conversa longa gasta a cota do dia em 3 a 7
  mensagens; no Pro, depende do teto por mensagem (bloco 1, sem valor) para
  não queimar 1/4 da franquia em uma pergunta.

### Opção C: generosa (Free 16 mil, Plus 64 mil, Pro 200 mil)

| Plano | Mensagem com contexto cheio | Na franquia |
| --- | --- | --- |
| Free | 6.699 µUSD (teto); 2.345 (mediana) | ≈ 1,5 a 4,5 mensagens por dia |
| Plus | 120.320 µUSD (teto); 56.550 (mediana) | 6,4% do mês; ≈ 16 a 33 mensagens |
| Pro | Astra 1.927.680 µUSD; GPT-5.5 Pro ≈ 8.261.000 | 34,1%; ≈ 146% do mês |

- **Custo no pior caso por mês:** a franquia; 35,9% e 36,0% do preço.
- **Abuso:** sem mudança no total; por mensagem, três perguntas com contexto
  cheio no Astra esvaziam o Pro.
- **Contexto enviado:** o modelo lembra quase tudo; acima de 128 mil, poucos
  modelos aceitam, então o limite do Pro vira `min` com o modelo quase sempre.
- **Prós:** a melhor experiência em conversas longas.
- **Contras:** a franquia do Free passa a render 1 a 4 mensagens em conversa
  longa; o usuário sente que "os pontos acabam rápido" sem entender por quê;
  é a opção que mais depende do aviso de conversa longa (#9) e do teto por
  mensagem.

### Recomendação: Free 4 mil (A), Plus 32 mil (B), Pro 64 mil (A)

Como o custo do mês é a franquia em qualquer opção, o limite de contexto decide
**quantas mensagens** a franquia rende numa conversa longa. No Free, 8 mil
reduz a cota diária a 3 a 7 mensagens em conversa longa; 4 mil mantém 4 a 11, e
o "continuar em novo chat" (bloco 1) resolve o resto. No Plus, 32 mil custa
3,6% do mês por mensagem cheia e cobre quase todas as conversas. No Pro,
128 mil só é seguro depois que o teto por mensagem do bloco 1 tiver valor: com
64 mil, a mensagem cheia no Astra fica em ≈ 15% da franquia, e o limite pode
subir para 128 mil sem deploy (campo em `plans/{id}`) quando o teto existir.
Cada plano pode ser decidido separadamente.

**Decisão:** opção A inteira: Free 4 mil, Plus **16 mil**, Pro 64 mil.
**Difere da recomendação no Plus** (32 mil): a mensagem com contexto cheio
custa ≈ 2,1% do mês (teto do Padrão) em vez de 3,6%, e a franquia rende
≈ 47 a 99 mensagens cheias em vez de 28 a 60, em troca de memória de ≈ 25 a
30 turnos em vez de quase toda a conversa. O aviso de conversa longa (50% do
contexto efetivo) aparece no Plus a partir de ≈ 8 mil tokens.

---

## 3.7 Limite de anexos por plano

O [ADR 0001](adr/0001-stack-e-arquitetura.md) deixa anexos **fora do MVP até o
bloco 7** (funcionalidades e custo). Anexo não é só limite: exige Cloud Storage
com rules, exclusão em cascata (`CONVERSATIONS` em
`functions/src/account/deletion.ts` passaria a apagar arquivos), exportação
LGPD, moderação de imagem e provedores ZDR com visão (bloco 4).

Custo de um anexo (todas **estimativas**, não medidas no spike):

- **Inferência:** o anexo vira tokens de entrada. Imagem: da ordem de 1.000 a
  2.000 tokens, conforme o modelo; PDF com texto: da ordem de 500 a 1.000
  tokens por página. Como os tokens contam no **limite de contexto** (3.6), o
  custo máximo de uma mensagem com anexo é o da mensagem com contexto cheio, já
  calculado acima.
- **OCR de PDF escaneado:** a OpenRouter oferece motores de leitura de PDF,
  um deles pago por página (da ordem de US$ 2 por 1.000 páginas; conferir na
  doc da OpenRouter). Fica fora da franquia se não for cobrado à parte.
- **Armazenamento:** Cloud Storage da ordem de US$ 0,02 a 0,03 por GB por mês
  (conferir na tabela do Google). **Acumula**: cada mês de upload soma ao
  custo dos meses seguintes enquanto o arquivo existir.

### Opção A: sem anexos no MVP, valores decididos no bloco 7 (escolhida)

| Plano | Anexos |
| --- | --- |
| Free, Plus e Pro | nenhum (`attachments.maxPerMessage: 0`) |

- **Custo no pior caso por mês:** a franquia; 35,9% e 36,0% do preço; zero de
  armazenamento.
- **Abuso:** nenhum vetor novo (upload, armazenamento, conteúdo ilegal em
  arquivo).
- **Contexto enviado:** só texto.
- **Prós:** segue o ADR; a #9 entrega o chat sem Cloud Storage; o campo já
  nasce em `plans/{id}` para ligar depois sem deploy de esquema.
- **Contras:** sem leitura de PDF ou imagem, um recurso que os concorrentes têm
  e que ajuda a vender o Pro.

### Opção B: por mensagem e por dia, com tipos por plano

| Plano | Por mensagem | Por dia | Tamanho | Tipos |
| --- | --- | --- | --- | --- |
| Free | 0 | 0 | — | — |
| Plus | 3 | 20 | 10 MB | imagem (PNG, JPEG, WebP) e PDF |
| Pro | 10 | 100 | 25 MB | imagem, PDF e texto (TXT, MD, CSV) |

- **Custo no pior caso por mês:** inferência = franquia (35,9% e 36,0%);
  armazenamento no teto: Plus 20 × 10 MB × 30 = 6 GB/mês (≈ US$ 0,16 a mais
  **a cada mês** de retenção), Pro 100 × 25 MB × 30 = 75 GB/mês (≈ US$ 1,95 a
  mais a cada mês). A folga até 40% do preço é ≈ US$ 0,67 no Pro e
  ≈ US$ 0,23 no Plus, então o Pro passa da meta já no primeiro mês no teto e o
  Plus no segundo (estimativa). Precisa de retenção curta dos arquivos (ex.: apagar o arquivo
  depois de N dias e guardar só o texto extraído).
- **Abuso:** quem usa o app como depósito de arquivos gasta armazenamento sem
  gastar franquia.
- **Contexto enviado:** 10 imagens numa mensagem ≈ 10 a 20 mil tokens; com o
  contexto do Pro em 64 mil, sobra pouco histórico.
- **Prós:** limite diário é o mesmo mecanismo da cota do Free; boa experiência.
- **Contras:** o custo de armazenamento é aberto sem retenção; um contador
  diário a mais na transação.

### Opção C: por mês (a proposta do `opcoes-bloco-3-planos.md`)

| Plano | Por mês | Tamanho | Tipos |
| --- | --- | --- | --- |
| Free | 0 | — | — |
| Plus | 5 | 10 MB | imagem e PDF |
| Pro | 50 | 50 MB | imagem e PDF |

- **Custo no pior caso por mês:** inferência = franquia (35,9% e 36,0%);
  armazenamento: Plus 50 MB/mês, Pro 2,5 GB/mês (≈ US$ 0,07 a mais a cada mês
  de retenção, estimativa). Sem retenção, o Pro passa da folga até 40%
  (≈ US$ 0,67) depois de ≈ 10 meses no teto; o Plus fica dentro da meta.
- **Abuso:** o depósito de arquivos fica limitado a 2,5 GB/mês por conta Pro.
- **Contexto enviado:** igual à B por mensagem.
- **Prós:** custo de armazenamento pequeno e conhecido; fácil de explicar
  ("50 arquivos por mês").
- **Contras:** 5 por mês no Plus é pouco para quem quer o recurso; o contador
  mensal precisa seguir o ciclo da franquia; um PDF de 50 MB pode passar do
  contexto do plano e precisa ser recusado ou cortado.

### Recomendação: A no MVP; C como ponto de partida quando o bloco 7 liberar

O ADR já exclui anexos do MVP, e ligar o recurso exige Cloud Storage, rules,
exclusão em cascata, exportação e moderação de imagem, que nenhuma issue
aberta cobre. O campo `attachments` nasce em `plans/{id}` com `0`, para não
mudar o esquema depois. Quando o bloco 7 decidir anexos, C é a base mais
segura, porque o armazenamento fica limitado por mês; B só com retenção curta
dos arquivos.

**Decisão:** opção A, igual à recomendação: sem anexos no MVP. Os valores e a
base (B ou C) ficam para o bloco 7.

---

## 3.8 Quantidade da cota diária do Free

A cota é uma franquia em pontos (ADR), não um contador de mensagens; o número
de mensagens abaixo é o de mensagens **típicas na mediana do Básico**
(350 µUSD = 1 ponto). Ela também é dada ao assinante que zerou a franquia
(bloco 2), por isso entra na conta da meta dos pagos.

| Opção | Pontos/dia | `allowanceNanoUsd` | Mensagens típicas/dia | Custo por conta no teto (mês) | Plus zerado | Pro zerado |
| --- | --- | --- | --- | --- | --- | --- |
| A | 15 | 5.250.000 | 15 (≈ 58 no Llama 3.1 8B) | US$ 0,16 (R$ 0,90) | 38,9% do preço | 37,0% |
| B | 30 | 10.500.000 | 30 (≈ 116 no Llama 3.1 8B) | US$ 0,32 (R$ 1,80) | **41,9%** | 38,0% |
| C | 50 | 17.500.000 | 50 (≈ 194 no Llama 3.1 8B) | US$ 0,53 (R$ 3,00) | **46,0%** | 39,3% |

"Plus zerado" e "Pro zerado" = franquia mensal inteira + 30 dias de cota do
Free, o pior caso do assinante (bloco 2), em % do preço.

### Opção A: 15 pontos por dia

- **Custo no pior caso:** US$ 0,16 por conta Free por mês; 100 contas falsas
  no teto ≈ US$ 15,80/mês. Assinante zerado dentro da meta (≤ 38,9%).
- **Abuso:** cada conta falsa rende US$ 0,16/mês, ≈ 1,3 a 8 vezes o custo do
  SMS de cadastro (US$ 0,02 a 0,12): o menor incentivo à fazenda de contas.
- **Contexto enviado:** com o contexto de 4 mil, ≈ 2 (teto do Básico) a 6
  (mediana) mensagens de conversa longa por dia.
- **Prós:** o menor subsídio; mantém todos os planos dentro de 40% no pior
  caso.
- **Contras:** 15 mensagens por dia é pouco para conhecer o produto; o Free é
  o teste (bloco 3: não há teste grátis), e um teste pobre converte menos.

### Opção B: 30 pontos por dia (escolhida)

- **Custo no pior caso:** US$ 0,32 por conta por mês (o número que os blocos
  2, 3 e 6 já usaram); 100 contas falsas ≈ US$ 31,50/mês. O Plus zerado vai a
  **41,9%** do preço, 1,9 p.p. acima da meta no pior caso (um assinante que
  zera no primeiro dia e usa a cota cheia por 30 dias).
- **Abuso:** uma conta falsa rende ≈ 3 a 16 vezes o custo do SMS por mês.
- **Contexto enviado:** ≈ 11 mensagens de conversa longa por dia (contexto de
  4 mil, mediana do Básico).
- **Prós:** é a sugestão da análise de monetização (20 a 30 mensagens) e a
  base de todas as contas já feitas; dá um teste real do produto.
- **Contras:** o pior caso do Plus passa de 40%; pede o freio global (#11) e a
  conferência mensal do uso do Free.

### Opção C: 50 pontos por dia

- **Custo no pior caso:** US$ 0,53 por conta por mês; 100 contas falsas
  ≈ US$ 52,50/mês. O Plus zerado vai a **46,0%** do preço.
- **Abuso:** o maior ganho por conta falsa; o SMS deixa de pesar.
- **Contexto enviado:** ≈ 18 mensagens de conversa longa por dia.
- **Prós:** Free generoso, bom para aquisição.
- **Contras:** passa da meta no Plus zerado; o Free fica perto do que o Plus
  oferece no Básico em uso leve, o que enfraquece o motivo de assinar.

### Recomendação: B (30 pontos por dia), com a ressalva do Plus zerado

É o valor que sustentou as decisões dos blocos 2, 3 e 6, e dá um teste real do
produto, que é o papel do Free. O estouro da meta só acontece no pior caso
combinado (Plus que zera no primeiro dia e usa a cota cheia por 30 dias) e
fica em 1,9 p.p. Se esse pior caso não for aceitável, A resolve, ou a cota dada
ao assinante zerado pode ser menor que a do Free (ex.: 15 pontos), sem mudar o
Free; isso alteraria a decisão do bloco 2 e precisa de escolha explícita. Como
a cota é um campo de `plans/free`, o valor muda sem deploy depois de medir o
uso real.

**Decisão:** opção B, igual à recomendação: 30 pontos por dia. **Ressalva
registrada:** no pior caso, o Plus que esgota a franquia e usa a cota do Free
por 30 dias chega a **41,9% do preço**, acima da meta de 35% a 40%. A cota
menor para o assinante zerado não foi adotada.

---

## Decisões

Decididas pelo Vinicius em 03/12/2026.

| Item | Opção | Free | Plus | Pro | Campo em `plans/{id}` | Igual à recomendação? |
| --- | --- | --- | --- | --- | --- | --- |
| `max_tokens` (3.5) | B | 1.024 | 2.048 | 8.192 | `maxTokens` | sim |
| Contexto (3.6) | A | 4 mil | 16 mil | 64 mil | `contextTokens` | **não no Plus** (recomendado: 32 mil) |
| Anexos (3.7) | A | nenhum | nenhum | nenhum | não lido no MVP | sim |
| Cota do Free (3.8) | B | 30 pontos/dia | — | — | `allowanceNanoUsd` (período diário pelo `planId`) | sim, com a ressalva do Plus zerado a 41,9% |

Pendências ligadas que este documento **não** resolve: o valor do teto de
custo por mensagem (bloco 1), o freio global diário (#11), os anexos em si
(bloco 7) e a cota do Free para o assinante zerado no código
([Pendências de código](#pendências-de-código), item 4).

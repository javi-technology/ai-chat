# Opções para o bloco 2: franquia e estouro (issue #4)

Material de apoio para as quatro decisões do bloco 2 de
[`regras-de-negocio-chat-ia.md`](regras-de-negocio-chat-ia.md). **Nada aqui está
decidido**: o campo **Decisão** do bloco 2 continua vazio até o dono do projeto
escolher. Cada item traz 2 ou 3 opções com custo, previsibilidade e impacto em
ledger, cota diária e textos da interface, e uma recomendação justificada.

## Base usada (e o que falta)

Fontes lidas: bloco 1 do documento de regras,
[`analise-monetizacao-chat-ia.md`](analise-monetizacao-chat-ia.md),
[ADR 0001](adr/0001-stack-e-arquitetura.md) e o
[spike da OpenRouter](spikes/openrouter.md).

| Dado                                                           | Valor                                                      | Fonte                       |
| -------------------------------------------------------------- | ---------------------------------------------------------- | --------------------------- |
| Custo de uma mensagem típica (1.000 tokens entrada, 500 saída) | mediana Básico 350 µUSD, Padrão 2.350, Avançado 8.000, Premium 35.000 (≈ 1 : 7 : 23 : 100) | spike, preço de tabela      |
| Verba de inferência do Plus                                    | 35 a 40% do preço; no Plus de R$ 39, ~R$ 14 ≈ US$ 2,60/mês | análise (estimativa do autor) |
| Cota do Free sugerida                                          | 20 a 30 mensagens/dia em modelo barato                     | análise                     |
| Taxa da OpenRouter na compra de créditos                       | 5,5% (mínimo US$ 0,80)                                     | análise                     |
| Saldo pode ficar levemente negativo                            | custo real acima da reserva é cobrado mesmo assim          | ADR 0001                    |

**O que não existe e por isso não foi inventado:**

- **Preço dos planos**: os valores da análise (Plus R$ 29 a 39, Pro R$ 79 a 99)
  são "estimativas minhas, não dados de mercado", nas palavras do próprio
  documento. O catálogo e os planos são da issue #5.
- **Fator pontos/USD**: o bloco 1 decidiu que existe e é revisto mensalmente,
  mas o valor não foi definido. Por isso os números abaixo estão em µUSD e em
  "mensagens típicas", não em pontos.
- **Planilha de unidade econômica**: a análise cita como "próximo passo
  possível"; ela não foi feita.

Contas derivadas (só aritmética sobre os dados acima):

- **Free** com 30 mensagens/dia na mediana do Básico: 30 × 350 = 10.500 µUSD
  por dia, ≈ US$ 0,32/mês para quem usa a cota inteira todo dia. Em modelo
  como o Llama 3.1 8B (90 µUSD), ≈ US$ 0,08/mês.
- **Plus** com US$ 2,60/mês de verba: ≈ 7.400 mensagens típicas no Básico,
  1.100 no Padrão, 325 no Avançado ou 74 no Premium.

---

## 2.1 Franquia mensal, diária ou as duas?

### Opção A: diária no Free, mensal nos pagos

- **Custo:** o teto por usuário é a própria franquia (mensal nos pagos, diária
  no Free). Nenhum custo extra.
- **Previsibilidade:** boa por mês; num dia isolado um assinante pode gastar a
  franquia inteira (ex.: as 74 mensagens Premium do Plus num dia só). O freio
  global diário da issue #11 cobre o risco agregado.
- **Ledger:** um lançamento `franquia` por período, id determinístico.
  Free: `franquia-AAAA-MM-DD_franquia` (já no ADR). Pagos:
  `franquia-<cicloId>_franquia`, criado na primeira reserva do ciclo, com o
  ciclo vindo da assinatura (bloco 5); até existir gateway, o ciclo é o mês
  civil em `America/Sao_Paulo`.
- **Cota diária:** só o Free tem. Já está desenhada no ADR, sem cron.
- **Interface:** Free: "Você tem X pontos hoje. Renova à meia-noite."
  Pagos: "X pontos até DD/MM."

### Opção B: as duas nos pagos (mensal com teto diário de uso)

Franquia mensal, mas o consumo por dia fica limitado a uma fração dela
(ex.: 1/10).

- **Custo:** igual ao A no mês; o teto só espalha o gasto.
- **Previsibilidade:** a melhor das três para o caixa diário.
- **Ledger:** o teto diário não é lançamento; é uma checagem na reserva que
  soma os `consumo` do dia. Exige consulta agregada por dia (ou um contador
  diário na carteira) dentro da transação de reserva.
- **Cota diária:** passa a existir para todos os planos, com regra diferente
  por plano.
- **Interface:** um segundo limite a explicar: "Você atingiu o limite de hoje
  (X de Y pontos). Seu saldo do mês continua disponível amanhã." Tende a gerar
  a sensação de "paguei e estou bloqueado".

### Opção C: só diária para todos

- **Custo:** teto mensal ≈ 30 × cota diária; previsível.
- **Previsibilidade:** a maior por usuário, mas o assinante que usa pouco em
  dias seguidos perde o que não usou (a franquia "expira" todo dia).
- **Ledger:** o mesmo mecanismo do Free para todos; nada novo.
- **Cota diária:** é a única cota.
- **Interface:** simples de explicar, mas fraca como argumento de venda de um
  plano pago ("X pontos por dia" parece pouco ao lado de "Y por mês").

### Recomendação: A

O teto mensal já limita o custo por assinante, então o limite diário dos pagos
(B) só melhora o caixa diário, ao preço de uma fricção que o usuário pagante
sente. O risco de um pico de muitos usuários num dia fica com o freio global da
issue #11 e com o rate limit do bloco 6. A opção A reaproveita o mecanismo de
franquia do ADR, que já está desenhado, e vale sem gateway (ciclo = mês civil).

---

## 2.2 Créditos não usados: acumulam, expiram ou acumulam com limite?

Vale para a **franquia** (Free e pagos). A recarga avulsa está no item 2.4.

### Opção A: expiram no fim do período ("completa até a franquia")

No início de cada período, o lançamento `franquia` não soma a franquia cheia:
soma só o que falta para chegar nela (`franquia − saldo de franquia restante`).
O efeito é a sobra expirar, sem precisar de lançamento negativo de expiração.

- **Custo:** o menor. Preserva o efeito descrito na análise: "quem paga e não
  usa a franquia inteira ajuda a cobrir os usuários pesados".
- **Previsibilidade:** a maior; o custo máximo de cada usuário num período é a
  franquia daquele período.
- **Ledger:** nenhum tipo novo. O valor do lançamento `franquia` passa a ser
  calculado. Se a recarga não expirar (2.4), a carteira precisa separar o saldo
  por origem (`franchisePoints` e `topupPoints`) e o `consumo` gasta primeiro a
  franquia. Saldo de franquia negativo (custo acima da reserva) precisa de
  regra: a fórmula acima perdoa a dívida; a alternativa é carregá-la (ver
  perguntas).
- **Cota diária:** é exatamente o comportamento esperado do Free: a cota do dia
  não soma com a de ontem.
- **Interface:** "Seus pontos do plano renovam em DD/MM e não acumulam."
  Mostrar a data de renovação ao lado do saldo.

### Opção B: acumulam sem limite

- **Custo:** cada mês de franquia foi pago, então o custo total não passa da
  receita; mas some o subsídio dos que usam pouco, e a verba de 35 a 40% vira
  piso de custo real em vez de teto.
- **Previsibilidade:** a pior: um usuário que guarda 6 meses pode gastar 6
  franquias num mês. Também cresce um passivo (pontos devidos) sem limite.
- **Ledger:** o mais simples: `franquia` sempre com o valor cheio, sem separar
  origem.
- **Cota diária:** inviável para o Free (o abuso por acúmulo anularia a cota);
  o Free teria de expirar de qualquer forma.
- **Interface:** "Seus pontos não expiram." Bom argumento de venda.

### Opção C: acumulam com teto (ex.: até 1 franquia de sobra, saldo máximo de 2×)

- **Custo:** intermediário; o subsídio cai mas não some.
- **Previsibilidade:** pico máximo conhecido (2× a franquia num período).
- **Ledger:** o lançamento `franquia` é calculado como
  `min(franquia, teto − saldo de franquia)`; também precisa separar origem
  quando houver recarga.
- **Cota diária:** o Free continuaria sem acúmulo (o teto seria só dos pagos),
  ou seja, duas regras.
- **Interface:** a mais difícil de explicar: "Até X pontos não usados passam
  para o próximo mês."

### Recomendação: A (expiram), nos pagos e no Free

É a única opção em que o custo máximo por usuário é conhecido e em que a conta
de sustentabilidade da análise continua valendo. É uma regra só para todos os
planos, sem lançamento de expiração e sem cron. Se o acúmulo virar argumento
de venda depois, C entra sem migração de ledger (só muda a fórmula do
lançamento `franquia`).

---

## 2.3 Ao acabar a franquia: bloqueia, cai para modelo barato ou oferece recarga?

O ADR já define o mecanismo: se o saldo livre não cobre o pior caso, a reserva
responde `402` com `code: 'INSUFFICIENT_BALANCE'` e alternativas, sem chamar a
OpenRouter. A decisão é **quais alternativas** e se existe algum uso depois de
zerar.

### Opção A: bloqueia e oferece recarga ou upgrade

- **Custo:** zero de inferência depois de zerar.
- **Previsibilidade:** total.
- **Ledger:** nada novo.
- **Cota diária:** nada novo.
- **Interface:** "Seus pontos acabaram. Recarregue ou faça upgrade para
  continuar. Seus pontos renovam em DD/MM." **No MVP não há gateway (bloco 5,
  issue #10)**, então recarga e upgrade não existem: na prática o usuário fica
  bloqueado até a renovação.

### Opção B: cai automaticamente para um modelo barato sem cobrar

- **Custo:** aberto: inferência sem receita, sem teto, a não ser que se crie um
  limite, e aí vira a opção C.
- **Previsibilidade:** baixa.
- **Ledger:** consumo de custo real sem débito de pontos precisaria de um tipo
  novo (ex.: `cortesia`) para manter custo e saldo auditáveis.
- **Cota diária:** nenhuma, salvo se for criada.
- **Interface:** troca de modelo silenciosa confunde ("por que a resposta
  piorou?"); teria de ser avisada a cada mensagem.

### Opção C: bloqueia com alternativas, e o pago nunca fica abaixo do Free

1. Se o saldo livre cobre o pior caso de uma faixa mais barata, oferecer essa
   faixa (o ADR já prevê).
2. Se não cobre nenhuma, bloquear e oferecer recarga ou upgrade quando o
   gateway existir.
3. O assinante que zerou recebe a **cota diária do Free** (mesma franquia
   diária, só modelos do Free), porque um pago não deveria ficar pior que um
   gratuito.

- **Custo:** o do item 3, limitado pela cota do Free: ≈ US$ 0,32/mês por
  assinante zerado que usa a cota inteira todo dia (30 mensagens na mediana do
  Básico).
- **Previsibilidade:** alta; o pior caso é conhecido.
- **Ledger:** o item 3 é o mesmo lançamento `franquia` diário do Free, com o id
  `franquia-AAAA-MM-DD_franquia`, então não há tipo novo. Mas o saldo precisa
  saber de qual franquia vem cada ponto, para que a franquia diária só pague
  modelos do Free; isso reforça a separação por origem do 2.2.
- **Cota diária:** passa a valer também para assinante zerado.
- **Interface:** "Seus pontos do plano acabaram. Você pode continuar com os
  modelos básicos (X pontos hoje) ou recarregar. Seus pontos renovam em
  DD/MM." O seletor de modelo mostra as faixas indisponíveis como bloqueadas,
  com o motivo.

### Recomendação: C, com o item 3 opcional

Os itens 1 e 2 são o que o ADR já descreve e custam zero. O item 3 custa
centavos por usuário, é limitado e evita a pior experiência possível no MVP:
como não há gateway, sem ele o assinante que zera fica sem nada até a
renovação. Se o item 3 for rejeitado, o comportamento vira o A.

---

## 2.4 Recarga avulsa expira? Em quanto tempo?

### Opção A: não expira

- **Custo:** a recarga é paga à vista, então não há custo sem receita. A
  variação cambial já é absorvida pelo fator pontos/USD (bloco 1): se o dólar
  sobe, cada mensagem custa mais pontos, e a margem se mantém.
- **Previsibilidade:** passivo (pontos vendidos e não usados) cresce sem prazo,
  mas não traz risco de margem.
- **Ledger:** lançamento `recarga` sem validade. Exige saldo separado por
  origem se a franquia expirar (2.2), e a ordem de consumo: **franquia
  primeiro, recarga depois**.
- **Cota diária:** não afeta.
- **Interface:** "Pontos de recarga não expiram e são usados depois dos pontos
  do plano." Saldo exibido em duas partes: "do plano" e "de recarga".

### Opção B: expira em 12 meses a partir da compra

- **Custo:** igual ao A, com algum ganho de pontos não usados.
- **Previsibilidade:** passivo com prazo conhecido.
- **Ledger:** cada recarga vira um lote com validade; consumo em ordem de
  vencimento (o lote mais antigo primeiro); precisa de tipo novo (ex.:
  `expiracao`, negativo) e de um job que crie esses lançamentos. É a opção que
  mais complica o módulo `billing`.
- **Cota diária:** não afeta.
- **Interface:** "X pontos de recarga vencem em DD/MM." Exige aviso antes do
  vencimento (e-mail ou banner).

### Opção C: válida enquanto a conta estiver ativa (expira só após N meses sem uso, ou ao encerrar a conta)

- **Custo:** igual ao A.
- **Previsibilidade:** passivo limitado às contas ativas.
- **Ledger:** um só saldo de recarga por usuário, sem lotes; a expiração por
  inatividade é um único lançamento `expiracao` por conta, feito por job.
- **Cota diária:** não afeta.
- **Interface:** "Pontos de recarga não expiram enquanto você usar a conta."
  Precisa de aviso antes de expirar por inatividade.

### Recomendação: A (não expira) no lançamento

É a regra mais simples no ledger (sem lotes, sem job), a mais fácil de explicar
e a que menos expõe a questão de consumidor: expirar crédito pago é tema
sensível no Brasil e precisaria de revisão jurídica (bloco 9, issue #12) antes
de virar regra. Se o passivo incomodar, C pode entrar depois com um único
lançamento por conta inativa. A recarga só existe com gateway (issue #10);
decidir agora serve para o ledger já nascer com saldo separado por origem.

---

## Resumo do impacto, se as recomendações forem aceitas

Especificação para as issues #7 (créditos) e #10 (cobrança):

- **Ledger:** os quatro tipos do bloco 1 bastam (`franquia`, `recarga`,
  `consumo`, `estorno`); nenhum tipo `expiracao` ou `cortesia`. O valor de
  `franquia` passa a ser "o que falta para completar a franquia do período".
- **Carteira:** `wallets/{uid}` separa `franchisePoints` e `topupPoints` (além
  de `heldPoints`); o `consumo` debita primeiro a franquia e depois a recarga, e
  o lançamento registra quanto saiu de cada origem. A franquia diária do Free
  dada a um assinante zerado (2.3, item 3) só paga modelos do Free.
- **Ids de franquia:** `franquia-AAAA-MM-DD_franquia` (diária) e
  `franquia-<cicloId>_franquia` (mensal; ciclo = mês civil até o gateway).
- **Cota diária:** só para Free e para assinante zerado; sem cron.
- **Códigos de erro:** `INSUFFICIENT_BALANCE` (já no ADR), com as alternativas:
  faixa mais barata coberta, franquia do Free disponível, recarga ou upgrade
  (as duas últimas só depois da issue #10).
- **Textos da interface:** saldo com data de renovação; aviso de que a franquia
  não acumula; saldo em duas partes quando houver recarga; mensagem de saldo
  esgotado com as alternativas; faixas bloqueadas no seletor com o motivo.

## Perguntas para o dono do projeto

1. **Franquia:** diária no Free e mensal nos pagos (recomendado), ou também um
   teto diário nos pagos?
2. **Sobra da franquia:** expira no fim do período (recomendado), acumula sem
   limite, ou acumula com teto (qual)?
3. **Saldo de franquia negativo** (custo real acima da reserva): perdoar na
   renovação (mais simples) ou descontar da franquia seguinte?
4. **Ao zerar:** bloquear oferecendo faixa mais barata e recarga, e dar ao
   assinante zerado a cota diária do Free (recomendado)? Ou só bloquear?
5. **Recarga avulsa:** não expira (recomendado), 12 meses da compra, ou expira
   só por inatividade (quantos meses)?
6. **Free pode comprar recarga**, ou recarga é só para assinantes? (Afeta a
   regra de cota diária e não está em nenhum documento.)

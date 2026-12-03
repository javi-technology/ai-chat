# Opções para o bloco 3: planos, catálogo e ciclo de assinatura (issue #5)

Material de apoio para as quatro decisões do bloco 3 de
[`regras-de-negocio-chat-ia.md`](regras-de-negocio-chat-ia.md). **Nada aqui está
decidido**: o campo **Decisão** do bloco 3 continua vazio até o dono do projeto
escolher. Cada item traz 2 ou 3 opções com prós, contras e a margem resultante,
e uma recomendação justificada.

## Base usada (e o que falta)

Fontes lidas: blocos 1 e 2 do documento de regras (decididos),
[`opcoes-bloco-2-franquia.md`](opcoes-bloco-2-franquia.md),
[`analise-monetizacao-chat-ia.md`](analise-monetizacao-chat-ia.md),
o [ADR 0001](adr/0001-stack-e-arquitetura.md) e o
[spike da OpenRouter](spikes/openrouter.md) (issue #3).

| Dado | Valor | Fonte |
| --- | --- | --- |
| Mensagem típica (1.000 tokens de entrada + 500 de saída), mediana por faixa | Básico 350 µUSD, Padrão 2.350, Avançado 8.000, Premium 35.000 (≈ 1 : 7 : 23 : 100) | spike, preço de tabela |
| Faixas do catálogo | Básico ≤ 1.000 µUSD/mensagem; Padrão ≤ 5.000; Avançado ≤ 20.000; Premium > 20.000 | spike |
| Meta de inferência | 35 a 40% do preço do plano | análise (estimativa do autor) |
| Raciocínio | só em Avançado e Premium; consome `max_tokens` e pode esvaziar a resposta (estorno) | blocos 1 e 3, spike |
| Franquia | mensal nos pagos, diária no Free, não acumula | bloco 2 (decidido) |
| Fator pontos/USD | existe, versionado, revisto mensalmente, **valor não definido** | bloco 1 |
| Taxa da OpenRouter | 5,5% (mínimo US$ 0,80) por compra de crédito | análise |
| Gateway | ainda não escolhido; sem ele não há assinatura nem recarga | bloco 5, issue #10 |

**O que não existe e por isso não foi inventado:**

- **Preço final dos planos.** A análise diz "R$ 29 a 39" e "R$ 79 a 99" e
  declara que são "estimativas minhas, não dados de mercado". As contas abaixo
  usam **Plus R$ 39 e Pro R$ 89** como hipótese de trabalho, não como decisão.
- **Fator pontos/USD.** Como o valor não existe, as franquias estão em **US$ de
  inferência** e em "mensagens típicas", nunca em pontos. Quando o fator for
  definido, `franquiaPoints = verbaUSD × fator`.
- **Regime tributário e alíquota** (bloco 5, issue #12).
- **Taxa do gateway** (bloco 5, issue #10).
- **Planilha de unidade econômica**: a análise a cita como próximo passo; ela
  não foi feita. Este documento é a conta mínima que a substitui para o bloco 3.

### Premissas da conta (a confirmar)

| Premissa | Valor usado | Efeito se mudar |
| --- | --- | --- |
| Câmbio | US$ 1 = R$ 5,40 (a análise usou ≈ 5,38 ao converter R$ 14 em US$ 2,60) | cada R$ 0,10 no dólar muda a verba em ~2% |
| Impostos | 6% (Simples Nacional, faixa inicial) | a 12%, a sobra cai de 54% para 50,4% do preço |
| Gateway | 4,0% misto (Pix ~1%, cartão ~4,99% + R$ 0,49) | cartão puro come ~2,3 p.p. da sobra |
| Taxa da OpenRouter | 5,5% sobre a compra de crédito → custo de inferência ÷ 0,945 | é a maior fonte de erro em compras pequenas (ver abaixo) |
| Compra de crédito | em lote (ex.: US$ 200 a US$ 500 por vez) | abaixo de ~US$ 14,55 por compra, o mínimo de US$ 0,80 domina e a taxa efetiva passa de 30% |

A última linha importa: o mínimo de US$ 0,80 é **por compra**, não por
usuário. Comprando crédito em lote, o custo por usuário é 5,5% da inferência;
comprando US$ 2,60 por mês (a verba de um Plus), o mínimo pesaria 31%. A conta
abaixo supõe compra em lote e rateia 5,5%.

## 3.1 Quais modelos cada plano acessa e quem decide o catálogo?

Ponto central: como a franquia é **cobrada pelo custo real**, a margem de cada
plano é a mesma qualquer que seja a faixa liberada — a franquia acaba antes em
modelo caro. O que muda entre as opções é **quantas mensagens** a franquia
compra e como o plano é percebido, não o custo máximo.

### Opção A: escada por faixa — Free no Básico, Plus até o Padrão, Pro com tudo

- **Free:** Básico (Llama 3.1 8B, DeepSeek V4 Flash, Haiku, GPT-4o mini…).
- **Plus:** Básico + Padrão (GPT-5 mini, Gemini Flash…).
- **Pro:** as quatro faixas, incluindo Avançado e Premium (com raciocínio).
- **Prós:** a escada é fácil de explicar ("quanto mais caro, mais modelo"); o
  topo de linha vira o motivo de assinar o Pro; cada plano tem um salto claro.
- **Contras:** o Plus fica sem nenhum modelo "de nome" forte (Sonnet, GPT-5.5),
  que é o que o concorrente anuncia; o Pro concentra toda a atração.
- **Margem:** a do item "Conta por plano" abaixo; igual nas três opções.

### Opção B: Plus com um degrau a mais — Plus até o Avançado

- **Free:** Básico. **Plus:** Básico + Padrão + Avançado. **Pro:** tudo.
- **Prós:** o Plus passa a oferecer Sonnet/Opus e vira uma proposta bem mais
  forte contra os R$ 99 do ChatGPT Plus; aumenta a conversão do plano do meio.
- **Contras:** a franquia do Plus compra só ~307 mensagens típicas de Avançado
  (contra ~1.046 no Padrão): quem usa Sonnet todo dia esgota em uma semana e
  sente que "pagou e acabou". Exige comunicar "307 mensagens" sem assustar.
- **Margem:** idêntica (a franquia é a mesma); muda só a percepção de valor.

### Opção C: Premium fora dos planos — vendido como pacote

- **Free:** Básico. **Plus:** até Padrão. **Pro:** até Avançado; Premium só por
  pacote avulso ou recarga dedicada.
- **Prós:** isola a faixa mais volátil (100× o Básico, com `overrides` de preço
  e raciocínio caro) e cria uma linha de receita extra; protege o Pro de um uso
  intenso em GPT-5.5 Pro (120.000 µUSD/mensagem).
- **Contras:** é o modelo mais difícil de vender ("o plano mais caro não tem o
  modelo mais caro") e adiciona um produto a mais para o gateway (#10) e o
  ledger (pacote com faixa própria).
- **Margem:** a mesma; o pacote extra é receita adicional.

### Manutenção do catálogo: quem decide o quê

Separado da escada de acesso, é a decisão de **onde** o catálogo e os preços
vivem. O ADR já prevê `sincronizarModelos` diário e `models/{id}`.

#### Alternativa 1: Firestore + sincronização diária (recomendada)

- `models/{id}` guarda preço de entrada/saída em nano-USD, faixa, contexto,
  `supportsReasoning`, `overrides` e campos de exceção (`hidden`, `forcedBand`).
- `sincronizarModelos` faz `GET /api/v1/models` diário e atualiza **preço e
  faixa** de cada modelo; a faixa é derivada dos tetos do spike (1.000 / 5.000 /
  20.000 µUSD) e modelo de raciocínio é forçado para Avançado/Premium.
- `plans/{id}` (novo) guarda preço do plano, faixas liberadas, `max_tokens`,
  limite de contexto, anexos e franquia em pontos.
- **Mudança de preço sem deploy:** preço de modelo vem da API (sync diário);
  preço de plano é um campo de `plans/{id}` editado pelo console ou por script.
  Nenhum dos dois exige deploy. O cliente lê as duas coleções (leitura já
  prevista no ADR).
- **Prós:** é o que o ADR já desenhou; uma fonte só para web e Functions; preço
  de modelo nunca fica velho; troca de preço de plano é um campo, com auditoria
  do Firestore e PITR para reverter.
- **Contras:** não há tela para editar; um erro no console muda o preço para
  todos na hora. Mitigação: validação de schema na leitura e teste que rejeita
  `plans` incompleto.
- **Custo:** praticamente zero; o job diário já existe.

#### Alternativa 2: variável de ambiente / constante no código

- **Prós:** simples no começo; o valor entra no deploy e fica versionado.
- **Contras:** **mudar preço exige deploy** — exatamente o que a issue pede
  para evitar; sem histórico de quem mudou; um deploy de Functions para trocar
  um número. Só serve para limites técnicos (teto de faixa), não para preço.
- **Custo:** zero, mas não atende ao requisito.

#### Alternativa 3: painel administrativo próprio

- **Prós:** edição com validação, histórico e permissão; bom quando houver mais
  de uma pessoa mexendo.
- **Contras:** é uma tela nova, com autenticação de admin, auditoria e testes —
  escopo que não existe no MVP e não muda a margem.
- **Custo:** dias de trabalho; o Firestore por baixo é o mesmo da alternativa 1,
  então dá para começar nela e construir o painel depois sem migrar dados.

### Conta por plano (hipótese: Plus R$ 39, Pro R$ 89)

Preço → impostos (6%) e gateway (4%) → verba de inferência (40% do líquido,
já incluindo os 5,5% da OpenRouter):

| Plano | Preço | Impostos | Gateway | Verba de inferência (40%) | Sobra para infra + margem | % do preço |
| --- | --- | --- | --- | --- | --- | --- |
| Free | R$ 0 | — | — | ~R$ 1,70/mês por usuário no teto (30 mensagens/dia na mediana do Básico) | — | — |
| Plus | R$ 39 | R$ 2,34 | R$ 1,56 | **R$ 14,04 ≈ US$ 2,46** | R$ 21,06 | 54,0% |
| Pro | R$ 89 | R$ 5,34 | R$ 3,56 | **R$ 32,04 ≈ US$ 5,61** | R$ 48,06 | 54,0% |

Com 35% em vez de 40%, a verba cai para US$ 2,15 (Plus) e US$ 4,91 (Pro), e a
sobra sobe para 58,5%. A 12% de imposto, a sobra cai para 50,4%.

Franquia que essa verba compra, em mensagens típicas:

| Plano | Básico (350 µUSD) | Padrão (2.350) | Avançado (8.000) | Premium (35.000) |
| --- | --- | --- | --- | --- |
| Free | 30/dia (≈ 900/mês) | — | — | — |
| Plus | 7.020 | 1.046 | — (opção A) | — |
| Pro | 16.020 | 2.386 | 701 | 160 |

No modelo mais barato do catálogo (Llama 3.1 8B, 90 µUSD), o Free no teto custa
~US$ 0,08/mês (R$ 0,44); na mediana do Básico, ~US$ 0,32/mês (R$ 1,70). É o
número que o bloco 2 já usou.

Parâmetros do plano que a tabela acima ainda precisa fechar (proposta, não
decisão):

| Plano | `max_tokens` | Contexto | Anexos | Observação |
| --- | --- | --- | --- | --- |
| Free | 512 | 8 mil tokens | sem anexos | teto baixo mantém o custo diário previsível |
| Plus | 1.024 | 32 mil | 5/mês até 10 MB | cobre uso normal de chat |
| Pro | 4.096 | 128 mil | 50/mês até 50 MB | raciocínio consome o mesmo `max_tokens` |

O pior caso de uma mensagem no Pro é o que assusta: 128 mil tokens de entrada
no GPT-6.2 Astra (8 µUSD/token) custam **US$ 1,02**, 18% da franquia mensal, e
no GPT-5.5 Pro podem passar da franquia inteira. Por isso o limite de contexto
é teto do plano, mas vale `min(contexto do plano, contexto do modelo)` e o
teto de custo por mensagem do bloco 1 precisa recusar (ou avisar) quando uma
mensagem só consome mais de ~25% da franquia restante.

### Recomendação: A + Firestore com sincronização diária

A escada A é a mais fácil de comunicar e deixa o Pro com o motivo claro de
existir; a B aumenta a atratividade do Plus ao preço de uma franquia que
"acaba rápido" nos modelos de nome. A alternativa 1 de catálogo é a única que
cumpre "mudança de preço sem deploy" sem criar tela nova, e é o desenho que o
ADR já tem. O painel admin pode vir depois sobre os mesmos documentos.

## 3.2 Plano anual com desconto?

O plano anual paga 12 meses de uma vez e mantém a franquia **mensal** (bloco 2:
não acumula). O desconto sai da margem, então a conta é direta.

### Opção A: sem plano anual

- **Prós:** nenhuma regra nova de cobrança, reembolso ou proporcional anual;
  sem gateway, é o único cenário que já funciona (não há assinatura nenhuma).
- **Contras:** perde o caixa antecipado e o argumento de retenção; concorrentes
  oferecem anual; o churn mensal fica exposto.
- **Margem:** 54,0% (a mensal, sem desconto).

### Opção B: anual com 1 mês grátis (8,3%)

12 meses pelo preço de 11.

- **Prós:** desconto pequeno o bastante para caber na meta; Pix de uma vez
  reduz taxa e evita recorrência de cartão; melhora caixa e retenção.
- **Contras:** exige política de reembolso e cancelamento proporcional (bloco 5,
  issue #12); 8,3% é um desconto pouco chamativo ao lado dos concorrentes.
- **Margem:** R$ 39 × 11/12 = R$ 35,75/mês equivalente; líquido R$ 32,17;
  inferência de R$ 14,04 = **43,6%** da receita (3,6 p.p. acima da meta), sobra
  R$ 19,30/mês (54% do líquido). Para voltar aos 40%, a franquia teria de cair
  ~8% (US$ 2,25).

### Opção C: anual com 2 meses grátis (16,7%)

12 meses pelo preço de 10. É o desconto que o mercado usa.

- **Prós:** desconto visível ("2 meses grátis") e o maior ganho de retenção.
- **Contras:** come margem de verdade; exige franquia menor ou aceitar 48% de
  inferência; aumenta o passivo de serviço a entregar e o risco de reembolso.
- **Margem:** R$ 39 × 10/12 = R$ 32,50/mês equivalente; líquido R$ 29,25;
  inferência de R$ 14,04 = **48,0%** da receita. Para manter 40%, a franquia
  mensal do anual cai 17% (US$ 2,05 em vez de US$ 2,46) — um plano anual com
  franquia menor que a mensal, difícil de explicar.

### Recomendação: B (1 mês grátis), quando o gateway existir

Cabe quase na meta (43,6%), é simples de explicar e de reembolsar (11/12 do
valor por mês não usado), e o Pix anual elimina a recorrência de cartão. C só
faz sentido se o desconto for o argumento principal — e aí a franquia precisa
cair, o que complica a comunicação. No MVP, sem gateway, vale A.

## 3.3 Teste grátis (exige cartão?)

### Opção A: sem teste grátis — o Free é o teste

- **Prós:** custo zero de aquisição; nenhuma regra antiabuso nova; o Free já
  tem cota diária decidida no bloco 2 e serve de demonstração.
- **Contras:** converte menos que um teste de Plus; o usuário sente o modelo
  barato antes de pagar.
- **Custo/margem:** zero; o custo do Free (~R$ 1,70/mês no teto) já existe.

### Opção B: 7 dias de Plus sem cartão

- **Prós:** mostra exatamente o que o Plus entrega, sem fricção de cartão;
  funciona no MVP, que não tem gateway.
- **Contras:** abuso é o problema: cada teste no teto custa ~R$ 3,28 (7/30 da
  verba do Plus); 100 contas falsas = R$ 328. Exige verificação de e-mail
  (issue #8) e um limite por dispositivo/telefone, que ainda não existe; o
  teste pode ser usado para queimar crédito de modelo caro.
- **Custo/margem:** até R$ 3,28 por teste no teto (≈ R$ 0,98 com 30% de uso);
  some da margem do mês em que o teste roda, sem receita.

### Opção C: 7 dias de Plus com cartão (cobra no fim se não cancelar)

- **Prós:** abuso baixo; conversão maior; o padrão do mercado.
- **Contras:** **depende do gateway (#10)**, que não existe no MVP; adiciona
  autorização, estorno e tratamento de cartão recusado; fricção de cartão
  reduz o início do teste.
- **Custo/margem:** igual ao B; o cartão reduz o abuso, não o custo unitário.

### Recomendação: A no MVP, C depois do gateway

O Free já é o teste e não custa nada; um teste sem cartão antes de existir
antiabuso (issue #8) vira crédito grátis para conta falsa. Quando o gateway
entrar, C com franquia reduzida (ex.: 25% da franquia do Plus) limita o custo
por teste a ~R$ 0,82.

## 3.4 Upgrade, downgrade e proporcional no meio do ciclo

Sem gateway, não há troca de plano: só faz sentido depois da issue #10.

### Opção A: upgrade imediato com proporcional; downgrade no fim do ciclo

Na troca para cima, cobra a diferença dos dias restantes e libera a franquia
proporcional; na troca para baixo, o plano novo vale no próximo ciclo, sem
reembolso.

- **Prós:** o padrão do mercado; o usuário que precisa do modelo melhor não
  espera; a franquia acompanha o que ele pagou; o downgrade não gera dinheiro
  de volta.
- **Contras:** conta e ledger a mais. Exemplo: Plus → Pro no dia 15 cobra
  R$ 25,00 (metade de R$ 89 menos metade de R$ 39) e libera metade da franquia
  do Pro (~US$ 2,80). O ledger do bloco 2 tem **um** lançamento `franquia` por
  ciclo, com id determinístico; o upgrade precisa de um segundo id (ex.:
  `franquia-<cicloId>-upgrade-1_franquia`) ou de um `recarga` com origem
  "upgrade". É a decisão que mais mexe no billing.
- **Margem:** a mesma do plano novo, proporcional aos dias; a diferença cobrada
  cobre exatamente a franquia extra.

### Opção B: troca só na renovação

Upgrade e downgrade valem no próximo ciclo; o mês corrente não muda.

- **Prós:** nada muda no ledger, no gateway nem na franquia; é o que já
  funciona sem gateway.
- **Contras:** o usuário que quer subir espera até a renovação — e pode
  cancelar e reassinar, gerando duas cobranças e dois ciclos.
- **Margem:** inalterada.

### Opção C: upgrade e downgrade imediatos, com crédito em vez de reembolso

Troca para baixo devolve a diferença como `topupPoints` (não expira), não como
dinheiro.

- **Prós:** o usuário nunca perde o que pagou; reduz cancelamento.
- **Contras:** cria passivo de pontos sem receita nova; converte receita em
  crédito; é a opção mais generosa e a que mais exige regra contábil.
- **Margem:** a diferença vira passivo, não margem; o custo aparece quando os
  pontos forem usados.

### Recomendação: A, com B como regra do MVP

A é o comportamento esperado e o custo é de implementação, não de margem. No
MVP, sem gateway, vale B; quando a #10 entrar, A com a franquia proporcional.
Anual: manter a troca de plano só na renovação anual no primeiro momento, para
não prorratear um pagamento de 12 meses.

## Resumo do impacto, se as recomendações forem aceitas

Especificação para as issues #5, #7 e #10:

- **Catálogo:** `models/{id}` com preço em nano-USD, faixa derivada dos tetos
  (1.000 / 5.000 / 20.000 µUSD) e raciocínio forçado para Avançado/Premium;
  `sincronizarModelos` diário; nenhum preço de modelo em código.
- **Planos:** `plans/{id}` com preço, faixas liberadas, `max_tokens`, contexto,
  anexos e franquia; mudança de preço é edição de documento, sem deploy.
- **Preço:** Plus R$ 39, Pro R$ 89 (hipótese), com 40% de verba de inferência
  = US$ 2,46 e US$ 5,61 por mês; sobra de 54% antes de infraestrutura.
- **Anual:** 1 mês grátis (11/12), franquia mensal igual à mensal; só com
  gateway.
- **Teste:** nenhum no MVP; depois, 7 dias de Plus com cartão e franquia
  reduzida.
- **Troca de plano:** no MVP só na renovação; depois, upgrade proporcional
  imediato e downgrade no fim do ciclo.
- **Ledger (se A de 3.4 for aceita):** segundo id de `franquia` no ciclo para
  upgrade proporcional; nenhum tipo novo.
- **Interface:** seletor de modelo com faixas bloqueadas por plano e o motivo;
  aviso de quanto uma mensagem longa consome; data de renovação; preço do
  plano lido de `plans`.

## Perguntas para o dono do projeto

1. **Preço final** de Plus e Pro: R$ 39 e R$ 89 (hipótese da conta), outros
   valores da faixa da análise (29–39 / 79–99), ou outro?
2. **Escada de modelos:** Free no Básico, Plus até o Padrão e Pro com tudo
   (recomendado), Plus também com Avançado, ou Premium só em pacote?
3. **Catálogo:** Firestore com sincronização diária e preço de plano em
   `plans/{id}` (recomendado), variável de ambiente (exige deploy), ou painel
   admin agora?
4. **Anual:** sem anual no MVP (recomendado até o gateway), 1 mês grátis, ou
   2 meses grátis com franquia 17% menor?
5. **Teste grátis:** sem teste, com o Free como teste (recomendado no MVP),
   7 dias sem cartão, ou 7 dias com cartão (só depois da #10)?
6. **Troca de plano:** só na renovação no MVP (recomendado) e depois upgrade
   proporcional imediato? Downgrade devolve crédito ou só vale no próximo
   ciclo?
7. **Parâmetros do plano:** `max_tokens`, contexto e anexos da tabela proposta
   servem, ou quer outros limites?
8. **Premissas que fecham a conta:** alíquota de imposto, taxa do gateway e
   câmbio de referência. Sem eles, a margem de 54% é estimativa.

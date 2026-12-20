# Opções para o bloco 3: planos, catálogo e ciclo de assinatura (issue #5)

Material de apoio para as quatro decisões do bloco 3 de
[`regras-de-negocio-chat-ia.md`](regras-de-negocio-chat-ia.md). As quatro foram
**decididas** em 02/12/2026 e estão registradas no bloco 3 do documento de
regras; este arquivo fica como registro das opções avaliadas e das contas que
sustentaram a escolha. Os números abaixo usam os preços decididos: **Plus
R$ 29,90 e Pro R$ 89,90**.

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
| Preço dos planos | Free R$ 0; Plus R$ 29,90; Pro R$ 89,90 | decisão de 02/12/2026 |
| Raciocínio | só em Avançado e Premium; consome `max_tokens` e pode esvaziar a resposta (estorno) | blocos 1 e 3, spike |
| Franquia | mensal nos pagos, diária no Free, não acumula | bloco 2 (decidido) |
| Fator pontos/USD | existe, versionado, revisto mensalmente, **valor não definido** | bloco 1 |
| Taxa da OpenRouter | 5,5% (mínimo US$ 0,80) por compra de crédito | análise |
| Gateway | ainda não escolhido; sem ele não há assinatura nem recarga | bloco 5, issue #10 |

**O que não existe e por isso não foi inventado:**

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
| Taxa da OpenRouter | 5,5% sobre a compra de crédito → custo de inferência × 0,945 | é a maior fonte de erro em compras pequenas (ver abaixo) |
| Compra de crédito | em lote (ex.: US$ 200 a US$ 500 por vez) | abaixo de ~US$ 14,55 por compra, o mínimo de US$ 0,80 domina e a taxa efetiva passa de 30% |

A última linha importa: o mínimo de US$ 0,80 é **por compra**, não por
usuário. Comprando crédito em lote, o custo por usuário é 5,5% da inferência;
comprando US$ 2,11 por mês (a verba de um Plus), o mínimo pesaria ~38%. A conta
abaixo supõe compra em lote e rateia 5,5%.

## 3.1 Quais modelos cada plano acessa e quem decide o catálogo?

**Decidido:** opção A (escada por faixa) e catálogo no Firestore com
sincronização diária. As opções ficam abaixo como registro.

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
- **Contras:** a franquia do Plus compra só ~236 mensagens típicas de Avançado
  (contra ~802 no Padrão): quem usa Sonnet todo dia esgota em uma semana e
  sente que "pagou e acabou". Exige comunicar "236 mensagens" sem assustar.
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

#### Alternativa 1: Firestore + sincronização diária (decidida)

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

### Conta por plano (preços decididos: Plus R$ 29,90, Pro R$ 89,90)

Preço → impostos (6%) e gateway (4%) → verba de inferência (40% do líquido,
já incluindo os 5,5% da OpenRouter):

| Plano | Preço | Impostos | Gateway | Verba de inferência (40%) | Sobra para infra + margem | % do preço |
| --- | --- | --- | --- | --- | --- | --- |
| Free | R$ 0 | — | — | ~R$ 1,70/mês por usuário no teto (30 mensagens/dia na mediana do Básico) | — | — |
| Plus | R$ 29,90 | R$ 1,79 | R$ 1,20 | **R$ 10,76 ≈ US$ 1,88** | R$ 16,15 | 54,0% |
| Pro | R$ 89,90 | R$ 5,39 | R$ 3,60 | **R$ 32,36 ≈ US$ 5,66** | R$ 48,55 | 54,0% |

Com 35% em vez de 40%, a verba cai para US$ 1,65 (Plus) e US$ 4,96 (Pro), e a
sobra sobe para 58,5%. A 12% de imposto, a sobra cai para 50,4%.

Franquia que essa verba compra, em mensagens típicas:

| Plano | Básico (350 µUSD) | Padrão (2.350) | Avançado (8.000) | Premium (35.000) |
| --- | --- | --- | --- | --- |
| Free | 30/dia (≈ 900/mês) | — | — | — |
| Plus | 5.382 | 802 | — (opção A) | — |
| Pro | 16.182 | 2.410 | 708 | 162 |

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

## 3.2 Plano anual com desconto?

**Decidido (#118, prevalece sobre a decisão anterior):** 2 meses grátis
(opção C), 12 meses pelo preço de 10, sobre os preços da #10 (Plus R$ 30 e Pro
R$ 90): **Plus R$ 300/ano** e **Pro R$ 900/ano**, com a mesma franquia mensal.
A decisão anterior (1 mês grátis, opção B, R$ 330 e R$ 990) fica só como
registro histórico, assim como as opções abaixo, cuja margem usa os preços de
R$ 29,90 e R$ 89,90.

O plano anual paga 12 meses de uma vez e mantém a franquia **mensal** (bloco 2:
não acumula). O desconto sai da margem, então a conta é direta.

### Opção A: sem plano anual

- **Prós:** nenhuma regra nova de cobrança, reembolso ou proporcional anual;
  sem gateway, é o único cenário que já funciona (não há assinatura nenhuma).
- **Contras:** perde o caixa antecipado e o argumento de retenção; concorrentes
  oferecem anual; o churn mensal fica exposto.
- **Margem:** 54,0% (a mensal, sem desconto).

### Opção B: anual com 1 mês grátis (8,3%) — substituída pela C na #118

12 meses pelo preço de 11.

- **Prós:** desconto pequeno o bastante para caber na meta; Pix de uma vez
  reduz taxa e evita recorrência de cartão; melhora caixa e retenção.
- **Contras:** exige política de reembolso e cancelamento proporcional (bloco 5,
  issue #12); 8,3% é um desconto pouco chamativo ao lado dos concorrentes.
- **Margem:** R$ 29,90 × 11/12 = R$ 27,41/mês equivalente; líquido R$ 24,67;
  inferência de R$ 10,76 = **43,6%** da receita (3,6 p.p. acima da meta), sobra
  R$ 14,80/mês (54% do líquido). Para voltar aos 40%, a franquia teria de cair
  ~8% (US$ 1,73).

### Opção C: anual com 2 meses grátis (16,7%) — decidida na #118

12 meses pelo preço de 10. É o desconto que o mercado usa.

- **Prós:** desconto visível ("2 meses grátis") e o maior ganho de retenção.
- **Contras:** come margem de verdade; exige franquia menor ou aceitar 48% de
  inferência; aumenta o passivo de serviço a entregar e o risco de reembolso.
- **Margem:** R$ 29,90 × 10/12 = R$ 24,92/mês equivalente; líquido R$ 22,43;
  inferência de R$ 10,76 = **48,0%** da receita. Para manter 40%, a franquia
  mensal do anual cai 17% (US$ 1,57 em vez de US$ 1,88) — um plano anual com
  franquia menor que a mensal, difícil de explicar.

## 3.3 Teste grátis (exige cartão?)

**Decidido:** não há teste grátis; o Free é o teste. As opções ficam abaixo
como registro.

### Opção A: sem teste grátis — o Free é o teste

- **Prós:** custo zero de aquisição; nenhuma regra antiabuso nova; o Free já
  tem cota diária decidida no bloco 2 e serve de demonstração.
- **Contras:** converte menos que um teste de Plus; o usuário sente o modelo
  barato antes de pagar.
- **Custo/margem:** zero; o custo do Free (~R$ 1,70/mês no teto) já existe.

### Opção B: 7 dias de Plus sem cartão

- **Prós:** mostra exatamente o que o Plus entrega, sem fricção de cartão;
  funciona no MVP, que não tem gateway.
- **Contras:** abuso é o problema: cada teste no teto custa ~R$ 2,51 (7/30 da
  verba do Plus); 100 contas falsas = R$ 251. Exige verificação de e-mail
  (issue #8) e um limite por dispositivo/telefone, que ainda não existe; o
  teste pode ser usado para queimar crédito de modelo caro.
- **Custo/margem:** até R$ 2,51 por teste no teto (≈ R$ 0,75 com 30% de uso);
  some da margem do mês em que o teste roda, sem receita.

### Opção C: 7 dias de Plus com cartão (cobra no fim se não cancelar)

- **Prós:** abuso baixo; conversão maior; o padrão do mercado.
- **Contras:** **depende do gateway (#10)**, que não existe no MVP; adiciona
  autorização, estorno e tratamento de cartão recusado; fricção de cartão
  reduz o início do teste.
- **Custo/margem:** igual ao B; o cartão reduz o abuso, não o custo unitário.

## 3.4 Upgrade, downgrade e proporcional no meio do ciclo

**Decidido:** upgrade imediato proporcional, downgrade no fim do ciclo. As
opções ficam abaixo como registro. Sem gateway, não há troca de plano: só faz
sentido depois da issue #10.

### Opção A: upgrade imediato com proporcional; downgrade no fim do ciclo

Na troca para cima, cobra a diferença dos dias restantes e libera a franquia
proporcional; na troca para baixo, o plano novo vale no próximo ciclo, sem
reembolso.

- **Prós:** o padrão do mercado; o usuário que precisa do modelo melhor não
  espera; a franquia acompanha o que ele pagou; o downgrade não gera dinheiro
  de volta.
- **Contras:** conta e ledger a mais. Exemplo: Plus → Pro no dia 15 cobra
  R$ 30,00 (metade de R$ 89,90 menos metade de R$ 29,90) e libera metade da
  franquia do Pro (~US$ 2,83). O ledger do bloco 2 tem **um** lançamento
  `franquia` por ciclo, com id determinístico; o upgrade precisa de um segundo
  id (ex.: `franquia-<cicloId>-upgrade-1_franquia`) ou de um `recarga` com
  origem "upgrade". É a decisão que mais mexe no billing.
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

Anual: manter a troca de plano só na renovação anual no primeiro momento, para
não prorratear um pagamento de 12 meses (pendente no bloco 3).

## Resumo do impacto das decisões

Especificação para as issues #5, #7 e #10:

- **Catálogo:** `models/{id}` com preço em nano-USD, faixa derivada dos tetos
  (1.000 / 5.000 / 20.000 µUSD) e raciocínio forçado para Avançado/Premium;
  `sincronizarModelos` diário; nenhum preço de modelo em código.
- **Planos:** `plans/{id}` com preço, faixas liberadas, `max_tokens`, contexto,
  anexos e franquia; mudança de preço é edição de documento, sem deploy.
- **Preço:** Free R$ 0, Plus R$ 29,90 e Pro R$ 89,90; 40% de verba de
  inferência = US$ 1,88 e US$ 5,66 por mês (R$ 10,76 e R$ 32,36); sobra de 54%
  antes de infraestrutura.
- **Anual:** 2 meses grátis (10/12; #118, antes 1 mês grátis), franquia
  mensal igual à mensal; só com gateway.
- **Teste:** nenhum teste grátis; o Free é o teste.
- **Troca de plano:** no MVP só na renovação; depois, upgrade proporcional
  imediato e downgrade no fim do ciclo.
- **Ledger (upgrade proporcional):** segundo id de `franquia` no ciclo
  (`franquia-<cicloId>-upgrade-<n>_franquia`); nenhum tipo novo.
- **Interface:** seletor de modelo com faixas bloqueadas por plano e o motivo;
  aviso de quanto uma mensagem longa consome; data de renovação; preço do
  plano lido de `plans`.

## Pendências para fechar o bloco 3

1. **Parâmetros do plano:** `max_tokens`, limite de contexto e anexos por
   plano (proposta na tabela do 3.1) — o dono ainda não escolheu.
2. **Cota diária do Free** em pontos ou mensagens: o bloco 2 decidiu que é
   diária, não o tamanho; a conta usou 30 mensagens/dia (sugestão da análise).
3. **Fator pontos/USD:** valor não definido; a franquia fica em US$ de
   inferência até ele existir, e não foi inventado.
4. **Premissas que fecham a conta:** alíquota de imposto, taxa do gateway e
   câmbio de referência. Sem eles, a margem de 54% é estimativa.
5. **Anual:** reembolso e cancelamento proporcional (bloco 5, #12) e se a troca
   de plano no anual acontece só na renovação.

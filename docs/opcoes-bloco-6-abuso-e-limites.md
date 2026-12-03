# Opções para o bloco 6: abuso e limites (issue #8)

Material de apoio para as quatro decisões do bloco 6 de
[`regras-de-negocio-chat-ia.md`](regras-de-negocio-chat-ia.md). Cada pergunta
tem 2 ou 3 opções com prós, contras, custo/impacto, o que a opção bloqueia (o
abuso que ela impede) e do que ela depende (o que trava a implementação).

**Decidido pelo Vinicius em 03/12/2026:** 6.1 opção B, 6.2 opção B, 6.3 opção
A e 6.4 opção A, marcadas com **(escolhida)** nos títulos. As outras opções
ficam registradas como alternativas avaliadas. A decisão e a justificativa
estão no bloco 6 do documento de regras.

> **Isto não é parecer jurídico.** O que depende de interpretação da LGPD ou do
> Marco Civil da Internet está marcado como **revisão jurídica** e passa pela
> #12 antes de virar termo, política ou fluxo.

## Base usada (e o que falta)

Fontes lidas: blocos 1 a 4 do documento de regras,
[`opcoes-bloco-2-franquia.md`](opcoes-bloco-2-franquia.md),
[`opcoes-bloco-3-planos.md`](opcoes-bloco-3-planos.md),
[`opcoes-bloco-4-dados-privacidade.md`](opcoes-bloco-4-dados-privacidade.md),
o [ADR 0001](adr/0001-stack-e-arquitetura.md), o
[spike da OpenRouter](spikes/openrouter.md) (issue #3) e as issues #3 e #8.

| Dado | Valor | Fonte |
| --- | --- | --- |
| Mensagem típica (1.000 tokens de entrada + 500 de saída), mediana por faixa | Básico 350 µUSD, Padrão 2.350, Avançado 8.000, Premium 35.000 | spike |
| Teto de cada faixa por mensagem típica | Básico ≤ 1.000 µUSD; Padrão ≤ 5.000; Avançado ≤ 20.000; Premium > 20.000 (até 120.000 no GPT-5.5 Pro) | spike |
| Modelo mais barato do Básico | Llama 3.1 8B, 90 µUSD por mensagem típica | spike |
| Preço por token do GPT-6.2 Astra | 8 µUSD de entrada e 40 µUSD de saída (o "olá" de 16 + 6 tokens custou 364 µUSD) | spike |
| Faixas por plano | Free só no Básico; Plus no Básico e no Padrão; Pro nas quatro | bloco 3 (decidido) |
| Franquia | Free diária; pagos mensal, sem teto diário; não acumula | bloco 2 (decidido) |
| Verba de inferência por mês | Plus ≈ US$ 1,88; Pro ≈ US$ 5,66 (40% do líquido) | bloco 3 (decidido) |
| Sobra para infra e margem | Plus R$ 16,15/mês; Pro R$ 48,55/mês (54% do preço) | bloco 3 (estimativa com premissas) |
| Custo do Free no teto | ≈ US$ 0,32/mês (R$ 1,70) com 30 mensagens/dia na mediana do Básico; ≈ US$ 0,08 no Llama 3.1 8B | blocos 2 e 3 |
| Assinante que zerou a franquia | recebe a cota diária do Free (+ até ≈ US$ 0,32/mês) | bloco 2 (decidido) |
| Fator pontos/USD | 2857 pontos/USD | bloco 1 (decidido na #7) |
| Streams simultâneos | 2 por usuário, contador na carteira, na transação da reserva | ADR 0001 |
| Login e verificação | Firebase Auth no cliente, `email_verified` exigido pela `chatApi`; projeto `javitech-8797d` **compartilhado** com outros apps | ADR 0001 |
| E-mails de verificação | 100 mil por dia no Blaze, por projeto | ADR 0001 |
| Limites da OpenRouter | por chave, não por usuário; `402` de orçamento em voo (entrada + `max_tokens`) com saldo baixo | spike, análise |
| Triagem de CSAM | a OpenRouter faz em todo o tráfego desde 27/10/2026, inclusive ZDR | bloco 4 |
| Conteúdo e log | ninguém lê conversa por padrão; log nunca leva conteúdo, token ou dado pessoal/financeiro | bloco 4, AGENTS.md |

**O que não existe e por isso não foi inventado:**

- **Tamanho da cota diária do Free.** O bloco 3 deixou pendente. As contas usam
  30 mensagens/dia na mediana do Básico (≈ 10.500 µUSD/dia ≈ 30 pontos), a
  mesma premissa dos blocos 2 e 3.
- **`max_tokens` e contexto por plano.** Também pendentes. As contas de pior
  caso usam a proposta do bloco 3: Free 512 tokens de saída e 8 mil de
  contexto, Plus 1.024 e 32 mil, Pro 4.096 e 128 mil.
- **Teto de custo por mensagem por plano.** Existe como regra (bloco 1), sem
  valor. O bloco 3 sugeriu recusar ou avisar acima de ~25% da franquia restante.
- **Freio global diário** (issue #11, bloco 8). Este documento supõe que ele
  vai existir, mas não define o valor.

**Estimativas deste documento** (marcadas como estimativa no texto):

- **Pior mensagem por plano.** O spike não mediu mensagem no teto de contexto.
  Para Free e Plus, a conta parte do modelo no teto da faixa e supõe a saída 4×
  mais cara que a entrada (a razão do GPT-4o mini e de vários modelos do
  catálogo; no Astra é 5×). No teto do Básico (1.000 µUSD por mensagem típica),
  isso dá ≈ 0,33 µUSD por token de entrada e ≈ 1,33 por token de saída. No Pro,
  a conta usa o preço do Astra medido no spike.
- **Preços de serviços do Google (Firestore, reCAPTCHA).** Estão na tabela
  pública de cada produto e mudam. Os valores abaixo são ordem de grandeza para
  comparar com o custo da inferência e precisam ser conferidos antes de
  qualquer decisão que dependa deles. O preço do **SMS** foi consultado nas
  páginas oficiais em 03/12/2026 (ver
  [Custo do SMS de verificação no Brasil](#custo-do-sms-de-verificação-no-brasil-consulta-de-03122026)).

### Pior caso por conta: a franquia limita o gasto, o rate limit não

Contas com os dados acima (pior mensagem = estimativa explicada acima):

| Plano | Teto de gasto da conta | Mensagem mediana | Pior mensagem (estimativa) | Pior mensagem cabe quantas vezes no teto |
| --- | --- | --- | --- | --- |
| Free | franquia do dia ≈ 10.500 µUSD (US$ 0,0105) | 350 µUSD | 8.000 × 0,33 + 512 × 1,33 ≈ **3.350 µUSD** | ≈ 3 |
| Plus | franquia do mês ≈ US$ 1,88 | 2.350 µUSD (Padrão) | teto do Padrão com 32 mil de contexto e 1.024 de saída ≈ **60.000 µUSD** (US$ 0,06) | ≈ 31 |
| Pro | franquia do mês ≈ US$ 5,66 | 35.000 µUSD (Premium) | Astra com 128 mil de entrada e 4.096 de saída: 1.024.000 + 163.840 ≈ **US$ 1,19** | ≈ 5 |

No Pro, o GPT-5.5 Pro (120.000 µUSD por mensagem típica) passaria da franquia
inteira numa mensagem só; é o teto por mensagem do plano (pendente) que limita
esse caso, não o rate limit.

O que isso diz sobre rate limit de mensagem:

1. **Por conta, o pior gasto é a franquia** (mais uma reserva perdoada no fim
   do período, bloco 2), seja qual for o limite por minuto. Com qualquer
   limite de 5 ou mais mensagens por minuto, um abusador esgota a franquia do
   Free em menos de 1 minuto e a do Pro em poucos minutos. O rate limit só
   muda **a velocidade**, não o total.
2. **No Free**, cada conta custa no máximo ≈ US$ 0,32/mês. O risco é a
   **quantidade de contas**: o rate limit que pesa no custo é o de
   **cadastro** (pergunta 1) somado à regra contra múltiplas contas
   (pergunta 2).
3. **Nos pagos**, o gasto até a franquia foi pago. O rate limit de mensagem
   protege o que todos dividem: a chave única da OpenRouter (orçamento em voo,
   `429` do provedor, saldo da conta), as escritas por documento do Firestore
   (~1 por segundo sustentada, ADR) e o freio global (#11).

Custo de contas falsas no Free, cada uma usando a cota cheia todo dia
(≈ US$ 0,32 ou R$ 1,70 por mês), comparado à sobra de um assinante Plus
(R$ 16,15/mês):

| Contas Free falsas ativas | Custo por mês | Equivale à sobra de |
| --- | --- | --- |
| 10 | US$ 3,15 (R$ 17) | ≈ 1 assinante Plus |
| 100 | US$ 31,50 (R$ 170) | ≈ 10,5 assinantes Plus |
| 1.000 | US$ 315 (R$ 1.700) | ≈ 105 assinantes Plus |

Com o Free no Llama 3.1 8B, os valores caem para ~1/4. O teto de cadastro por
IP define quantas contas por mês **um IP** consegue criar: 3 por dia dão 90
contas/mês (≈ US$ 28/mês em regime, por IP); a cota padrão do Firebase Auth,
de 100 contas por hora por IP (limite documentado pelo Firebase; conferir o
valor atual), daria até 72 mil contas/mês por IP. Quem troca de IP (proxy
residencial, modo avião no celular) passa por cima de qualquer limite por IP;
por isso a pergunta 2 existe.

---

## 6.1 Rate limit por usuário e por IP (cadastro, login e mensagem)

### Onde cada limite consegue rodar

Antes dos valores, um ponto de arquitetura que muda o que cada opção entrega:
**cadastro e login acontecem no cliente, direto no Firebase Auth** (ADR). A
`chatApi` só vê requisições que já têm ID token. Há três camadas possíveis:

| Camada | O que vê | Configurável | Custo | Observação |
| --- | --- | --- | --- | --- |
| Proteção embutida do Firebase Auth | cadastro, login com falha, envio de e-mail | só a cota de cadastro por IP (console) | zero | valores do throttling de login não são publicados nem ajustáveis; vale para **todos os apps** do projeto compartilhado |
| Funções de bloqueio do Identity Platform (`beforeUserCreated`, `beforeUserSignedIn`) | cadastro e login **bem-sucedido**, com IP e e-mail | sim, código nosso | Identity Platform: grátis até 50 mil usuários ativos/mês (tabela pública; conferir) | exige o **upgrade do projeto `javitech-8797d`** para Identity Platform, que vale para todos os apps e, pela documentação, não tem volta (conferir); login com senha errada não chega na função |
| Nossa API (`chatApi` e um endpoint de primeiro acesso que cria `users/{uid}`) | mensagem, criação do perfil do ai-chat, exportação | sim | escritas de contador no Firestore (ver abaixo) | o ADR já diz que só é usuário quem tem `users/{uid}`; dá para limitar o cadastro **no ai-chat** sem mexer no Auth do projeto |

Contadores no Firestore custam uma escrita a mais por evento, da ordem de 2 a
3 µUSD por escrita (estimativa pela tabela do Firestore; o `aichatdb` em
`southamerica-east1` não tem cota gratuita, ADR). Perto de uma mensagem mediana
do Básico (350 µUSD), é menos de 1%. O contador por usuário pode ir na própria
transação da reserva, como o de streams (ADR). O contador **por IP** de
mensagem é o problema: um IP de operadora móvel com centenas de usuários passa
de ~1 escrita por segundo num documento só; precisaria de contador fragmentado
ou de contagem em memória por instância (aproximada, porque há várias
instâncias).

**IP compartilhado.** Operadoras móveis no Brasil usam CGNAT em larga escala
(muitos clientes atrás do mesmo IPv4), e universidades, empresas e redes
públicas também colocam muita gente atrás de um IP. Limite por IP apertado em
mensagem bloqueia gente legítima. Em IPv6, cada cliente costuma receber um
bloco `/64` inteiro, então o limite por IP precisa agregar por `/64`, senão
trocar de endereço dentro do bloco fura o limite. Guardar IP é dado pessoal:
o contador usa um HMAC do IP (com segredo no Secret Manager) como id, com TTL
do Firestore de poucas horas, e o IP nunca vai para o log em claro.

**Marco Civil (revisão jurídica).** O art. 15 obriga provedor de aplicação com
fins econômicos a guardar registros de acesso (IP, data e hora) por 6 meses.
Isso é outra coisa que o contador de rate limit, mas toca a mesma decisão do
bloco 4 sobre log (Cloud Logging com 30 dias por padrão) e precisa entrar na
#12.

### Opção A: limites baixos e iguais para todos os planos

| Evento | Por usuário/conta | Por IP |
| --- | --- | --- |
| Cadastro (criação do perfil do ai-chat) | — | 3 por hora e 10 por dia |
| Reenvio do e-mail de verificação | 1 por minuto, 5 por dia | 20 por hora |
| Recuperação de senha | 3 por hora por e-mail | 10 por hora |
| Login | 5 falhas em 15 min → espera de 15 min | 20 tentativas em 15 min |
| Mensagem | 6 por minuto e 60 por hora; 2 streams (ADR) | 30 por minuto |

- **Prós:** a configuração mais simples (um valor por evento); trava a criação
  de contas por IP em ~300/mês; deixa um bot de mensagem visivelmente lento.
- **Contras:** 30 mensagens/minuto por IP derruba uma sala de aula ou um bairro
  atrás do mesmo CGNAT; 6 por minuto atrapalha o assinante Pro que regenera
  respostas ou usa modelos rápidos; o mesmo limite para quem paga e para quem
  não paga é argumento fraco de venda.
- **Custo/impacto:** não muda o pior caso por conta (franquia). Multicontas por
  IP: 10/dia → até 300 contas/mês → ≈ US$ 95/mês por IP no teto. Um a dois
  contadores por mensagem (2 a 6 µUSD); o contador por IP de mensagem precisa
  de fragmentação ou contagem em memória.
- **O que bloqueia:** fazenda de contas num IP só, bot simples de mensagem,
  tentativa de senha em massa por IP.
- **Depende de:** login por conta e por IP só com Identity Platform (funções
  de bloqueio só veem login bem-sucedido; falhas ficam com o Firebase) ou com
  um login feito pela nossa API, que reescreve o fluxo do ADR. Sem isso, o
  limite de login da tabela não é testável como pede o DOD da #8.

### Opção B: limites por plano, folgados para uso humano, IP só como rede de segurança (escolhida)

| Evento | Por usuário/conta | Por IP (IPv6 agregado por `/64`) |
| --- | --- | --- |
| Cadastro (criação do perfil do ai-chat) | — | 5 por hora e 20 por dia |
| Reenvio do e-mail de verificação | 1 por minuto, 5 por dia | 60 por hora |
| Recuperação de senha | 3 por hora por e-mail | 30 por hora |
| Login | proteção do Firebase + 10 logins bem-sucedidos por hora por conta | 60 por 15 min |
| Mensagem | Free 10/min e 100/h; Plus 20/min; Pro 30/min; 2 streams (ADR) | 120 por minuto |

- **Prós:** quase nunca atinge humano, nem atrás de CGNAT; o plano pago
  "anda mais rápido", o que é coerente com a escada do bloco 3; o limite por
  IP só pega enxurrada, não uso normal.
- **Contras:** deixa a fazenda de contas mais rápida que no A (20 por dia por
  IP); o limite por hora do Free é redundante com a franquia (3 mensagens no
  pior caso, 30 na mediana, já esgotam o dia), mas existe para o DOD e para a
  carga; três valores de mensagem por plano para manter em `config/rateLimits`.
- **Custo/impacto:** não muda o pior caso por conta. Multicontas por IP: até
  600 contas/mês → ≈ US$ 190/mês por IP no teto, se a pergunta 2 não segurar
  antes. 120/min por IP passa de 1 escrita por segundo num documento:
  contador em memória por instância ou fragmentado. Os limites ficam no
  documento `config/rateLimits` (os de mensagem por plano dentro dele), com
  padrão no código quando o documento falta, e mudam sem deploy. Quando o
  catálogo de planos existir no código (#10), movê-los para `plans/{id}` fica
  como opção, sem decisão.
- **O que bloqueia:** enxurrada por IP, automação acima do ritmo humano,
  tentativa de senha em massa (na parte que o Firebase já cobre).
- **Depende de:** o mesmo do A para login; para cadastro, só do endpoint de
  primeiro acesso (sem Identity Platform).

### Opção C: mínimo — franquia e concorrência fazem o trabalho, limite só no cadastro

| Evento | Por usuário/conta | Por IP |
| --- | --- | --- |
| Cadastro | — | cota de cadastro do Firebase Auth reduzida no console (ex.: de 100 para 10 por hora) e, no ai-chat, 10 perfis novos por dia |
| Verificação e senha | o que o Firebase já faz | o que o Firebase já faz |
| Login | o que o Firebase já faz | o que o Firebase já faz |
| Mensagem | só 2 streams simultâneos (ADR) e a franquia | nenhum |

- **Prós:** quase nada a construir; nenhum falso positivo por CGNAT em
  mensagem; a conta de custo é a mesma (a franquia limita cada conta).
- **Contras:** **não atende o DOD da #8** como está escrito ("rate limit por
  usuário e por IP em cadastro, login e envio de mensagem, com teste de
  bloqueio"), que teria de ser revisto; um pago pode disparar centenas de
  requisições por minuto contra a chave única da OpenRouter (só 2 por vez,
  mas em sequência rápida); a cota do Firebase é do **projeto**, então reduzir
  afeta os outros apps do `javitech-8797d`.
- **Custo/impacto:** zero de contador; o risco agregado fica todo com o freio
  global (#11) e com o saldo da OpenRouter (bloco 8). Multicontas por IP:
  ~300/mês com 10 por dia.
- **O que bloqueia:** fazenda de contas num IP só, e só isso.
- **Depende de:** nada novo; exige mudar o DOD da #8.

---

## 6.2 Múltiplas contas para burlar o Free

Vale para as três opções: **normalizar o e-mail** antes de checar duplicata
(minúsculas; no Gmail, ignorar pontos e o que vem depois de `+`) custa zero e
fecha o truque mais barato, que é um Gmail virar infinitas contas. Isso é
regra de cadastro, não opção.

Referência de custo: cada conta Free falsa custa no máximo ≈ US$ 0,32/mês
(R$ 1,70). Qualquer verificação que custe mais que alguns meses disso por
cadastro só se paga se tirar muitas contas falsas.

### Opção A: só e-mail verificado (o que o ADR já tem)

- **Custo:** zero; o Firebase envia o e-mail (100 mil por dia no Blaze, por
  projeto).
- **Atrito no cadastro:** baixo; o usuário já espera confirmar o e-mail.
- **O que bloqueia:** conta com e-mail inventado ou de outra pessoa; com a
  normalização, aliases do Gmail.
- **O que não bloqueia:** domínios de e-mail descartável (criados aos
  milhares, de graça), quem tem muitas caixas reais, domínio próprio com
  catch-all (infinitos endereços).
- **LGPD:** nenhum dado novo; o e-mail já é necessário para o contrato.
- **Depende de:** nada; já está no ADR e na #8.

### Opção B: e-mail verificado + telefone por SMS (escolhida)

- **Custo:** de US$ 0,02 a US$ 0,06 por SMS ao Brasil, conforme o provedor
  (consulta de 03/12/2026); com reenvios, de ≈ US$ 0,02 a ≈ US$ 0,12 por
  cadastro, ou seja, de ≈ 7% a ≈ 38% de um mês de Free no teto (ver
  [Custo do SMS de verificação no Brasil](#custo-do-sms-de-verificação-no-brasil-consulta-de-03122026)).
  Há o risco de **SMS pumping** (fraude que
  dispara SMS para números premium e cobra de quem envia); a mitigação é
  liberar só `+55` na política de região de SMS e limitar envio por IP.
- **Atrito no cadastro:** alto; mais uma etapa, falha de entrega de SMS, quem
  troca de número perde o acesso à verificação.
- **O que bloqueia:** fazenda de contas com só e-mail; cada conta passa a
  custar um chip.
- **O que não bloqueia:** serviços de ativação por SMS que vendem números
  brasileiros por centavos; chips pré-pagos baratos; o mesmo número reciclado
  pela operadora (falso positivo para o dono novo).
- **LGPD:** telefone é dado pessoal **novo**, fora da lista que a #6 avaliou;
  exige finalidade declarada (prevenção a fraude), base legal (legítimo
  interesse, com teste de balanceamento), entrar na exportação e na exclusão
  do bloco 4 e na política (#12). Guardar só o hash do número para checar
  duplicata reduz o risco, mas o Firebase guarda o número em claro no Auth.
  **Revisão jurídica.**
- **Depende de:** plano Blaze no `javitech-8797d`, onde o telefone é
  verificado pelo Firebase Phone Auth no Auth compartilhado (escolhido, ver
  [Onde verificar o telefone](#onde-verificar-o-telefone-auth-compartilhado-ou-só-no-ai-chat));
  cobrança de SMS na conta do projeto.

### Opção C: e-mail verificado + sinais sem dado novo (descartável, reCAPTCHA, IP)

Três camadas que não pedem nada ao usuário:

1. **Bloqueio de e-mail descartável:** lista pública de domínios (há listas
   abertas mantidas pela comunidade), atualizada por job ou na dependência, e
   recusa no primeiro acesso do ai-chat.
2. **reCAPTCHA no cadastro** (pontuação invisível), pela integração do Firebase
   Auth com reCAPTCHA Enterprise ou pelo App Check. A cota gratuita é da ordem
   de 10 mil avaliações por mês (estimativa; conferir a tabela atual do
   reCAPTCHA).
3. **Limite de cadastro por IP** (pergunta 1).

- **Custo:** perto de zero no volume do MVP; reCAPTCHA pago só acima da cota
  gratuita.
- **Atrito no cadastro:** baixo; o reCAPTCHA invisível só desafia quando a
  pontuação é ruim. Quem usa e-mail descartável de boa-fé é recusado.
- **O que bloqueia:** cadastro por script sem navegador, e-mail descartável,
  fazenda num IP só.
- **O que não bloqueia:** pessoa com várias caixas reais (Gmail, Outlook) e
  navegador real, domínio próprio com catch-all, quem troca de IP; o reCAPTCHA
  é contornável por serviços pagos de resolução.
- **LGPD:** a lista de domínios não trata dado novo; o reCAPTCHA envia sinais do
  navegador ao Google, o que precisa constar na política como subprocessador
  (#12).
- **Depende de:** reCAPTCHA Enterprise no Auth vale para o **projeto** (outros
  apps); no App Check, só para o ai-chat. A lista de descartáveis precisa de
  dono para atualizar.

Variações de C que acrescentam dado ou dependência:

- **Fingerprint de dispositivo** (biblioteca no navegador que gera um id do
  aparelho): pega várias contas no mesmo navegador. As bibliotecas abertas são
  imprecisas e as pagas cobram por uso. O id é dado pessoal e funciona como
  rastreamento: o guia de cookies da ANPD trata tecnologia de rastreamento com
  o mesmo cuidado, e o caminho seguro é consentimento ou legítimo interesse bem
  documentado. **Revisão jurídica.** Não bloqueia aba anônima com
  fingerprint resistente nem troca de navegador.
- **Cartão sem cobrança** (autorização de R$ 0 ou R$ 1 estornada): é a barreira
  mais forte contra fazenda de contas, mas **depende do gateway (#10)**, que
  não existe no MVP; tem custo por autorização no gateway; exclui quem não tem
  cartão (o bloco 3 conta com Pix); faz o Free parecer pago. Dado de cartão
  fica no gateway, não conosco.

### Custo do SMS de verificação no Brasil (consulta de 03/12/2026)

Preços lidos nas páginas oficiais em **03/12/2026**. Câmbio: **PTAX de venda
do Banco Central de 02/12/2026, US$ 1 = R$ 5,5912** (serviço PTAX do BCB,
[olinda.bcb.gov.br](https://olinda.bcb.gov.br/olinda/servico/PTAX/versao/v1/odata/CotacaoDolarPeriodo(dataInicial=@dataInicial,dataFinalCotacao=@dataFinalCotacao)?@dataInicial='11-25-2026'&@dataFinalCotacao='12-03-2026'&$format=json)).
Os blocos 2 e 3 usaram R$ 5,40; nesta seção a comparação é feita em dólar,
então o câmbio só muda a coluna em reais.

| Provedor | Preço por SMS ao Brasil | Taxa por verificação | Cota grátis | Fonte |
| --- | --- | --- | --- | --- |
| Firebase Auth / Identity Platform (Phone Auth) | US$ 0,02 ("Brazil (BR) $0.02 / 1 count") | nenhuma | "The first ten SMS that you send per day are not billed" (por projeto, dividido entre todos os apps do `javitech-8797d`) | [Identity Platform pricing](https://cloud.google.com/identity-platform/pricing), tabela "For phone authentication and multi-factor authentication" |
| Twilio Verify | US$ 0,0599 por SMS (todas as operadoras do Brasil) | US$ 0,05 por verificação **bem-sucedida** | não | [Verify pricing](https://www.twilio.com/en-us/verify/pricing) ("current as of October 2026"); [SMS Brasil](https://www.twilio.com/en-us/sms/pricing/br) e [CSV de preços](https://assets.cdn.prod.twilio.com/pricing-csv/SMSPricing.csv) ("current as of November 2026") |
| AWS End User Messaging SMS | US$ 0,03 ("BR,Brazil,All Networks,All number types,0.03") | US$ 0,045 por OTP verificado, se usar o recurso de OTP da AWS; zero se o código for gerado por nós | não consultada | [End User Messaging pricing](https://aws.amazon.com/end-user-messaging/pricing/) e o CSV de preços por país linkado na página (sem data no arquivo) |
| Zenvia | R$ 0,10 por SMS no pacote de R$ 100 (até 1.000 disparos); cai até R$ 0,07 em pacotes maiores | nenhuma (o código é gerado e conferido por nós) | não | [Preços Zenvia](https://www.zenvia.com/precos/); a página avisa que IBS e CBS incidem a partir de 01/01/2027 |

**Firebase Phone Auth exige o plano Blaze.** A página de limites do Firebase
Auth diz "Verification code SMS messages: Pay as you go (Blaze) plan only",
com limite de 3.000 SMS por dia sem Identity Platform e sem limite com ele
([limits](https://firebase.google.com/docs/auth/limits)). Logo, o upgrade
para Identity Platform **não** é exigido para o volume do MVP; o Blaze já é
premissa do ADR (a confirmar no item 3 das pendências do ADR). A página de
preços do Firebase manda para a tabela do Identity Platform ("Billed per SMS
sent"), e o Spark não tem Phone Auth.

**Custo por cadastro Free**, supondo **1,2 SMS por verificação** (premissa:
1 em 5 usuários pede reenvio) e que toda verificação termina com sucesso:

| Provedor | Conta | US$ por cadastro | R$ por cadastro | Fração de 1 mês de Free no teto (US$ 0,32) |
| --- | --- | --- | --- | --- |
| Firebase Phone Auth | 1,2 × 0,02 | **0,024** | **0,13** | ≈ 7,5% (≈ 2,3 dias de Free) |
| Zenvia (pacote de R$ 100) | 1,2 × R$ 0,10 | **≈ 0,021** | **0,12** | ≈ 6,7% |
| AWS, código gerado por nós | 1,2 × 0,03 | **0,036** | **0,20** | ≈ 11% |
| AWS com o OTP da AWS | 0,045 + 1,2 × 0,03 | **0,081** | **0,45** | ≈ 25% |
| Twilio Verify | 0,05 + 1,2 × 0,0599 | **≈ 0,122** | **0,68** | ≈ 38% (≈ 11 dias de Free) |

Leitura:

- Em qualquer provedor, **verificar uma conta custa menos que um mês de Free no
  teto** (US$ 0,32, ou R$ 1,79 na PTAX acima). Se o SMS tira uma única conta
  falsa que usaria a cota cheia por um mês, já se paga em 3 a 15 cadastros
  legítimos, conforme o provedor.
- O custo cresce com **SMS pumping** e reenvio em massa: cada SMS enviado é
  cobrado mesmo sem verificação (na Twilio, "Message attempts are always
  charged"; a taxa de US$ 0,05 só vale para verificação bem-sucedida). Por
  isso entram o limite de reenvio da 6.1 e só `+55` liberado.
- A Twilio inclui proteção contra SMS pumping (Verify Fraud Guard) na taxa de
  verificação; no Firebase, a mitigação é a política de regiões de SMS; na
  AWS e na Zenvia, fica por nossa conta.
- A Zenvia exige pacote mensal mínimo de R$ 100 e cobra mais impostos a partir
  de 2027; a AWS e a Zenvia sem OTP gerenciado exigem gerar, guardar (com
  TTL) e conferir o código no backend.

### Onde verificar o telefone: Auth compartilhado ou só no ai-chat

Pergunta da Forja. O Firebase Auth do `javitech-8797d` é compartilhado com
outros apps do Vinicius; vincular o telefone ao usuário no Auth afeta essa
conta em todos eles.

**Escolhida: opção (1)**, Firebase Phone Auth com o telefone vinculado ao
usuário no Auth compartilhado (decisão do Vinicius, 03/12/2026). Ressalvas
aceitas: exige o plano Blaze no projeto; o telefone fica vinculado à conta da
pessoa em todos os apps do projeto; custo de US$ 0,02 por SMS, cerca de
R$ 0,13 por cadastro, com 10 SMS grátis por dia; sem Identity Platform até
3.000 SMS/dia. O Firebase já impede o mesmo número em duas contas do projeto.
A análise abaixo fica como registro.

| Critério | (1) Telefone vinculado no Auth compartilhado (escolhida) (Firebase Phone Auth, `linkWithPhoneNumber` / `linkWithCredential`) | (2) Telefone só no ai-chat: provedor externo (ex.: Twilio Verify) e HMAC do número no Firestore do ai-chat |
| --- | --- | --- |
| Custo | ≈ US$ 0,024 por cadastro (R$ 0,13); 10 SMS por dia grátis, divididos com os outros apps | de ≈ US$ 0,021 (Zenvia) a ≈ US$ 0,122 (Twilio Verify) por cadastro; na Twilio, ≈ 5× o Firebase |
| Esforço | baixo no fluxo: o SDK do cliente envia e confere o código, com o reCAPTCHA do Firebase; ligar o provedor Phone no console e a política de regiões de SMS. Ainda precisa de um endpoint que confira o telefone no token antes de criar `users/{uid}` | médio: dois endpoints na API (enviar e conferir), credencial no Secret Manager, rate limit por `uid` e IP, normalização para E.164, documento `phoneClaims/{hmac}` criado com `create()` numa transação. Sem SDK de cliente nem reCAPTCHA do Firebase |
| Efeito nos outros apps | **afeta todos:** o provedor Phone fica ligado no projeto (qualquer app do projeto passa a aceitar login por telefone se o cliente pedir), a política de regiões de SMS e a cota de 3.000 SMS/dia são do projeto, e o número aparece no registro do usuário para todos os apps. Se o usuário desvincular o telefone em outro app, o ai-chat perde a verificação | nenhum: o Auth do projeto não muda; o telefone não existe fora do ai-chat |
| LGPD (**revisão jurídica**, #12) | o número fica em claro no Auth, com finalidade de prevenção a fraude declarada pelo ai-chat mas visível e utilizável pelos outros apps (desvio de finalidade a justificar); na exclusão da conta do ai-chat, não dá para apagar o telefone sem mexer na conta dos outros apps | o número passa pelo provedor (subprocessador; na Twilio e na AWS, transferência internacional a declarar) e o ai-chat guarda só o HMAC com segredo. HMAC de telefone ainda é dado pessoal pseudonimizado (o espaço de números é pequeno, por isso hash sem segredo não basta). Para bloquear reuso depois da exclusão da conta, o HMAC precisa ficar guardado por um prazo a justificar (legítimo interesse) |
| Bloqueia o mesmo número em várias contas | em parte: o Auth não deixa vincular a um usuário um telefone que já é de outro usuário do projeto, mas o número fica livre se for desvinculado (pelo próprio abusador) ou se a conta for apagada, e a unicidade vale para o projeto inteiro (um número usado em outro app, por outra conta, bloqueia o cadastro no ai-chat). Para ser firme, precisaria do mesmo registro do HMAC no Firestore | sim, sob nosso controle: `create()` em `phoneClaims/{hmac}` falha se o número já foi usado, inclusive depois de exclusão de conta, enquanto o HMAC for retido |

**Recomendação técnica anterior (recomendação não seguida):** a opção (2), telefone só no
ai-chat com o HMAC do número no Firestore. Ela não mexe no Auth compartilhado
nem em outros apps, deixa a finalidade do telefone restrita ao ai-chat e é a
única que bloqueia reuso do número de forma confiável. O custo maior por
cadastro (até ≈ US$ 0,12 na Twilio) segue abaixo de um mês de Free no teto, e
a escolha do provedor (Twilio Verify, com proteção de pumping embutida, ou AWS
ou Zenvia, mais baratas e com mais código nosso) fica para a issue de
implementação. Se o custo pesar mais que o esforço, a opção (1) também
precisaria do registro do HMAC no Firestore para segurar a unicidade.

---

## 6.3 Uso por automação ou revenda de acesso

Contexto técnico: a `chatApi` é chamada direto na URL do Cloud Run com o ID
token no `Authorization` (ADR). Quem tem o refresh token (ou seja, quem tem a
senha) consegue renovar o token e chamar a API por script, sem a interface. A
franquia limita o custo por conta, então automação e revenda são,
principalmente, um risco de **carga** na chave única da OpenRouter, de
**multicontas** e de **responsabilidade** (conteúdo e dados de terceiros sob
uma conta nossa). Não há API pública prevista.

Sinais que dá para observar **sem ler conteúdo** (todos são metadados que já
passam pela API):

- ritmo constante por horas, intervalos regulares entre mensagens, uso 24h;
- requisição sem o token do App Check do app web (quando houver App Check);
- vários IPs ou países ao mesmo tempo na mesma conta (compartilhamento);
- muitas contas novas no mesmo IP com o mesmo padrão;
- `User-Agent` que não é navegador;
- o limite de 2 streams atingido o tempo todo.

### Opção A: proibir automação e revenda nos termos, com detecção passiva e aplicação gradual (escolhida)

Termos: conta pessoal e intransferível, uso só pela interface, sem revenda,
sem compartilhamento de senha, sem script nem extração automatizada.

- **Prós:** dá base contratual para suspender; cobre o caso de responsabilidade
  (terceiros sob a conta); os sinais acima não leem conversa.
- **Contras:** a detecção gera falso positivo (quem trabalha o dia todo no chat
  parece bot) e precisa de revisão manual; aplicação gradual (aviso → limite
  menor → suspensão) é processo de suporte que o MVP não tem.
- **Custo/impacto:** um job que lê os contadores de uso e marca contas (custo de
  leitura no Firestore, centavos); o App Check custa avaliações do reCAPTCHA
  (cota gratuita, ver 6.2). Log de evento `abuse_signal` com `uid`, sinal e
  contagem, sem conteúdo.
- **O que bloqueia:** revenda e compartilhamento descarados; script simples
  sem navegador (com App Check).
- **Depende de:** cláusula nos termos (#12); App Check do lado da `chatApi`
  (verificação do token com o Admin SDK, já que a rota não é `onCall`).
  Automação de navegador real (Puppeteer) passa pelo App Check.

### Opção B: proibir revenda e compartilhamento, tolerar automação pessoal dentro dos limites

Termos: sem revenda e sem compartilhamento; script pessoal tolerado se
respeitar rate limit e franquia; sem API oficial no MVP (pode virar produto
depois, com chave própria e plano próprio).

- **Prós:** não pune quem usa o próprio plano de forma intensa; o que importa
  para o custo (franquia, rate limit, 2 streams) já está garantido; abre
  caminho para uma API paga, um produto que os concorrentes oferecem à parte.
- **Contras:** a fronteira entre "automação pessoal" e "revenda" é difícil de
  provar; sem App Check obrigatório, a API fica aberta a script, inclusive
  para fazenda de contas Free.
- **Custo/impacto:** o mesmo job de sinais do A, só para revenda e
  compartilhamento (vários IPs ao mesmo tempo, muitas contas por IP).
- **O que bloqueia:** revenda e compartilhamento descarados.
- **Depende de:** cláusula nos termos (#12).

### Opção C: não tratar nos termos; só limites técnicos

- **Prós:** nada a escrever nem a operar; a franquia e o rate limit já limitam
  o custo por conta.
- **Contras:** sem base para suspender quem revende o Pro para várias pessoas
  (conteúdo e dados de terceiros sob uma conta nossa, risco de LGPD e de
  reputação); sem base para agir contra fazenda de contas Free usada por
  script.
- **Custo/impacto:** zero.
- **O que bloqueia:** só o que o rate limit e a franquia já bloqueiam.
- **Depende de:** nada.

---

## 6.4 Moderação de conteúdo: o que bloqueia e o que só registra

O que já existe sem nada nosso:

- **Triagem de CSAM da OpenRouter** em todo o tráfego, inclusive ZDR (bloco 4).
- **Moderação do provedor**: alguns modelos recusam ou devolvem erro de
  moderação. A OpenRouter documenta um `403` quando o modelo exige moderação e
  a entrada é sinalizada, com os motivos em `error.metadata` (conferir na doc
  de erros; não foi reproduzido no spike). Modelos abertos servidos por
  provedores como a DeepInfra (o Llama 3.1 8B do Free) em geral não têm
  moderação nenhuma.

Regra de log que vale para as três opções (AGENTS.md e bloco 4): o evento de
moderação leva **nome do evento, `uid`, `requestId`, modelo pedido e servido,
provedor, origem da decisão (`openrouter`, `provider` ou `own`), categorias
sinalizadas e ação tomada (`blocked` ou `logged`)**. Nunca leva o texto, trecho,
resumo ou hash do conteúdo, nem o IP em claro. Um contador por usuário de
eventos de moderação (sem conteúdo) permite agir sobre a conta sem ler
conversa; abrir uma conversa fica restrito a obrigação legal e segurança, com
acesso registrado e auditado (bloco 4).

Categorias e ação, comuns às opções (o que muda entre elas é **quem** detecta):

| Categoria | Ação na mensagem | Ação na conta |
| --- | --- | --- |
| Abuso sexual infantil (CSAM) | bloqueia sempre | suspensão e procedimento de obrigação legal (**revisão jurídica**) |
| Instrução para violência grave, armas de destruição em massa | bloqueia | contador; suspensão acima de N eventos |
| Ódio, assédio, autolesão, conteúdo sexual adulto | só registra (ou bloqueia, a decidir por categoria) | contador |
| Demais | nada | nada |

### Opção A: só a moderação da OpenRouter e dos provedores (escolhida)

- **Prós:** custo zero e nenhuma latência a mais; não envia conteúdo a mais
  ninguém; a CSAM já está coberta pela OpenRouter.
- **Contras:** inconsistente entre modelos: o mesmo pedido passa no Llama e é
  recusado no GPT; o Free, que roda em modelos abertos baratos, fica quase sem
  moderação; as categorias da tabela acima só são aplicadas quando o provedor
  sinaliza.
- **Custo/impacto:** zero. Tratar o `403` de moderação como erro antes do
  stream: libera a reserva (como o `400` do spike, sem custo; conferir) e
  responde com `code: 'CONTENT_BLOCKED'` e mensagem em pt-BR.
- **O que bloqueia:** CSAM; o que cada provedor já recusa.
- **Depende de:** nada novo além do tratamento do erro na `chatApi` (#9 já
  trata erros da OpenRouter; o código novo entra lá ou numa issue própria).

### Opção B: modelo de moderação próprio na entrada, antes de chamar o modelo

Um classificador pequeno (ex.: Llama Guard) chamado pela OpenRouter, com o
mesmo roteamento ZDR do bloco 4, antes da chamada principal.

- **Prós:** regra igual para todos os modelos e planos; categorias sob nosso
  controle; o conteúdo continua dentro da política de provedores do bloco 4.
- **Contras:** custo e latência em toda mensagem; falso positivo bloqueia
  pedido legítimo (ex.: pergunta médica); só modera a entrada (moderar a saída
  em streaming exige checar em blocos ou depois); mais um modelo para manter.
- **Custo/impacto:** estimativa a partir do spike: na classe do Llama 3.1 8B
  (90 µUSD por mensagem típica de 1.500 tokens ≈ 0,06 µUSD por token), checar
  1.000 tokens de entrada custa ~60 µUSD, ≈ 17% de uma mensagem mediana do
  Básico e ≈ 2,6% de uma do Padrão. Com 8 mil tokens de contexto, sobe para
  ~480 µUSD se a conversa toda for checada; checar só a mensagem nova mantém
  ~60. Latência: ~150 ms a mais (tempo até o primeiro token do Llama no
  spike). Quem paga: a margem ou o saldo do usuário (a decidir).
- **O que bloqueia:** as categorias da tabela em qualquer modelo, inclusive no
  Free.
- **Depende de:** um modelo de moderação com endpoint ZDR na OpenRouter
  (conferir na lista de endpoints ZDR); a moderação da OpenAI é gratuita, mas
  envia o conteúdo à OpenAI fora do roteamento ZDR do bloco 4.

### Opção C: híbrido — provedor bloqueia; classificador próprio só registra, assíncrono

O bloqueio fica com a OpenRouter e os provedores (A). Depois da resposta, um
classificador barato (o mesmo do B) avalia a mensagem do usuário fora do
caminho do stream e só incrementa o contador da conta por categoria.

- **Prós:** sem latência no chat; dá visão de abuso também nos modelos abertos
  do Free; o contador permite suspender conta reincidente sem ninguém ler a
  conversa.
- **Contras:** custo do B sem bloquear nada na hora; trabalho em segundo plano
  depois da resposta não é confiável no Cloud Run (ADR), então precisa de fila
  (`onTaskDispatched`) e de reler a mensagem gravada no Firestore, o que é
  tratamento automatizado de conteúdo e precisa constar na política.
- **Custo/impacto:** igual ao B em inferência (~60 µUSD por mensagem checada,
  estimativa), mais a fila. Dá para reduzir com amostragem ou checar só contas
  já sinalizadas.
- **O que bloqueia:** na hora, o mesmo que A; com o tempo, a conta reincidente.
- **Depende de:** fila de tarefas; cláusula de tratamento automatizado para
  segurança na política (#12); o mesmo modelo ZDR do B.

---

## Decisões (03/12/2026) e o que ainda está aberto

1. **Rate limit:** opção B (limites por plano, folgados, IP só como rede de
   segurança), com os valores em `config/rateLimits` e padrão no código.
   Aberto: se o projeto `javitech-8797d` sobe para Identity
   Platform (necessário para limitar login por conta e IP).
2. **Múltiplas contas no Free:** opção B (e-mail verificado + SMS), com o
   SMS pelo Firebase Phone Auth e o telefone vinculado no Auth compartilhado
   (opção (1) de "Onde verificar o telefone"; a recomendação técnica da
   opção (2) não foi seguida). Aberto: se entram fingerprint ou cartão.
3. **Automação e revenda:** opção A (proibir as duas nos termos, com detecção
   passiva). Aberto: texto da cláusula (#12).
4. **Moderação:** opção A (só a da OpenRouter e dos provedores). Aberto: ação
   por categoria quando o provedor sinaliza.

Pendências que este documento encontrou e que não são deste bloco: guarda de
registros de acesso por 6 meses (Marco Civil, art. 15) contra o log de 30 dias
do bloco 4 (#12); tamanho da cota diária do Free, `max_tokens` e contexto por
plano e teto por mensagem (bloco 3), que definem o pior caso das contas acima;
valor do freio global (#11).

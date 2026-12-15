# Regras de negócio: chat com IA via OpenRouter

Lista de pontos a definir. Cada item tem um campo **Decisão** para preencher.
Os blocos 1 a 4 afetam a arquitetura e devem ser decididos antes de codar.

---

## 1. Unidade de consumo (decidido)

- [x] O que é um crédito: tokens, dólar ou pontos abstratos?
  - **Decisão:** pontos internos, ancorados no custo real. O usuário vê "pontos"; por baixo, registra-se o custo real em USD devolvido pela OpenRouter, guardado como inteiro em **nano-USD** (1 nUSD = US$ 0,000000001). A margem é ajustada pelo fator de conversão pontos/USD, versionado, não pelo preço dos planos. Isso também absorve variação cambial (câmbio + IOF + taxa de pagamento embutidos no fator, revisão mensal).
  - **Por que nano-USD e não micro-USD (spike #3):** uma mensagem curta no Básico custa ~0,55 µUSD; com inteiros em micro-USD, o arredondamento por lançamento distorceria o custo do plano Free. Em nano-USD o custo real cabe sem arredondamento relevante. Inteiros em nano-USD cabem com folga no `Number.MAX_SAFE_INTEGER` do JS (~9 × 10¹⁵ nUSD ≈ US$ 9 milhões por valor) e no inteiro de 64 bits do Firestore (~9,2 × 10¹⁸ nUSD ≈ US$ 9,2 bilhões).
  - **De onde vem o custo (spike #3):** no fim normal do stream, `usage` (tokens e `cost`) vem sempre no último chunk antes de `[DONE]`; o parâmetro `usage: {include: true}` está obsoleto e não deve ser usado como garantia. No abort ou na desconexão não há `usage`: o custo sai de `GET /api/v1/generation` (`total_cost`) com atraso, respondendo `404` por ~8 s e às vezes por mais de 30 s, então a consulta precisa de novas tentativas, e ausência de custo nunca vira cobrança zero.
- [x] Como pesar cada modelo (ex.: 1 ponto no modelo barato, N no topo de linha)?
  - **Decisão:** debitar o custo real após a resposta (tokens de entrada e saída vezes o preço do modelo). Na interface, agrupar os modelos em 3 ou 4 faixas (Básico, Padrão, Avançado, Premium) com custo indicativo por mensagem (ex.: ~1 / ~5 / ~20 pontos). Sem tabela manual de pesos.
- [x] Contexto longo e anexos custam mais? Como mostrar isso ao usuário?
  - **Decisão:** sim, cobrados pelo custo real. Contexto: limite por plano, com truncamento ou resumo automático acima dele; aviso na interface quando a conversa estiver longa ("continuar em novo chat economiza pontos"); prompt caching nos modelos que suportam. Anexos: limite de tamanho e quantidade por plano.
  - **Decisão (aviso de conversa longa, #9):** o aviso aparece quando a entrada estimada da conversa chega a **50% do contexto efetivo**, o menor entre o limite do plano e o do modelo escolhido, com o texto "Esta conversa está longa: cada mensagem reenvia o histórico e custa mais pontos. Continuar em um novo chat economiza pontos." e um botão "Novo chat".
  - **Decisão (acima do limite de contexto, #9):** no MVP não há truncamento nem resumo automático. A mensagem que passa do contexto efetivo é recusada com `400`, `code: 'CONTEXT_TOO_LONG'`, sugerindo continuar em um novo chat, sem reservar saldo nem chamar a OpenRouter. Truncar mudaria o que o modelo vê sem avisar, e o resumo tem custo próprio.
  - **Registro (contexto com respostas parciais, #9):** o histórico enviado ao modelo inclui as respostas parciais de mensagens canceladas (`interrupted`) ou que falharam no meio (`error`), com o texto que chegou a ser gerado; resposta parcial vazia fica de fora. Assim o modelo vê o mesmo histórico que a pessoa vê na tela, e esses tokens entram no custo da mensagem seguinte.
- [x] Teto de custo por mensagem, para uma requisição não estourar a franquia.
  - **Decisão:** reserva antes, acerto depois. Antes do envio, estimar o pior caso (entrada estimada + `max_tokens` de saída × preço) e reservar do saldo; após a resposta, debitar o real e devolver a diferença. `max_tokens` definido por plano. A reserva cobre `max_tokens` incluindo os tokens de raciocínio, que contam como saída e consomem o mesmo teto. Streaming interrompido cobra o custo real do que o provedor gerou (ver abort abaixo). Se o saldo não cobre o pior caso, oferecer modelo mais barato ou recarga em vez de falhar.
- [x] Registro de consumo (adicionado).
  - **Decisão:** livro-razão imutável (só inserção), com tipo (franquia, recarga, consumo, estorno), valor, id da requisição, modelo efetivamente servido, tokens, custo em nano-USD e fator pontos/USD usado. O saldo é a soma dos lançamentos. Serve para auditoria e disputas.
- [x] Conversão de custo em pontos (adicionado na #7).
  - **Decisão:** saldo e lançamentos em **micropontos** inteiros (1 ponto = 1.000.000 micropontos; a interface mostra pontos). O fator pontos/USD é um **inteiro** de pontos por USD, versionado em `conversionRates/{id}`, e cada lançamento grava o id e o valor do fator usado. A conversão é `micropoints = ceil(costNanoUsd × pointsPerUsd / 1000)`, em aritmética inteira (sem ponto flutuante), com **arredondamento para cima** no consumo e na reserva; o erro máximo é de 1 microponto por lançamento, a favor da margem. **Valor inicial do fator: 2857 pontos/USD** (uma mensagem típica do Básico, ~350 µUSD, vale ~1 ponto).
- [x] Abort e provedores que não cancelam a geração (adicionado após o spike #3).
  - **Decisão:** no abort, cobra-se o que o provedor gerou, não o que o usuário viu: provedores como Google, Google AI Studio, AWS Bedrock, Groq e Mistral seguem gerando depois do cancelamento. Nas faixas Avançado e Premium (corte acima de 5.000 µUSD por mensagem típica), preferir provedores que cancelam a geração, via `provider.order`/`provider.ignore`. Quando não houver provedor que cancele, a regra continua "cobra o custo real". Aviso na interface sobre isso fica para quando houver caso real.
- [x] Resposta vazia por raciocínio (adicionado após o spike #3).
  - **Decisão:** quando o raciocínio consome todo o `max_tokens` e nenhum texto é entregue ao usuário (`finish_reason: "length"` sem conteúdo), o consumo é estornado integralmente: o usuário não paga. O custo fica com a margem.
- [x] Modelos de raciocínio por faixa (adicionado após o spike #3).
  - **Decisão:** modelos de raciocínio só entram no catálogo de Avançado e Premium; não entram em Básico, Padrão nem no plano Free.

## 2. Franquia e estouro

Opções avaliadas em [`opcoes-bloco-2-franquia.md`](opcoes-bloco-2-franquia.md).

- [x] Franquia mensal, diária ou as duas?
  - **Decisão:** diária no Free e mensal nos pagos, sem teto diário nos pagos. O teto mensal já limita o custo por assinante, e o pico agregado fica com o freio global (#11) e o rate limit (bloco 6). Ids: `allowance-AAAA-MM-DD_allowance` (diária, data em `America/Sao_Paulo`) e `allowance-<cicloId>_allowance` (mensal; ciclo = mês civil até existir gateway).
- [x] Créditos não usados: acumulam, expiram ou acumulam com limite?
  - **Decisão:** a franquia não acumula: expira no fim do período, no Free e nos pagos. O lançamento `allowance` soma só o que falta para completar a franquia do período, então não há lançamento de expiração nem cron. Mantém o custo máximo por usuário conhecido e o subsídio de quem usa pouco. Como a recarga não expira, `wallets/{uid}` separa `franchisePoints` e `topupPoints`, e o consumo gasta primeiro a franquia.
  - **Decisão (saldo de franquia negativo):** perdoado na renovação. Quando o custo real passa da reserva e o saldo de franquia fica negativo, o lançamento `allowance` do período seguinte completa a franquia cheia, sem descontar a dívida. O valor é limitado pela reserva do pior caso, então a perda é pequena e conhecida, e a regra mantém a fórmula de "completar até a franquia" sem caso especial.
- [x] Ao acabar a franquia: bloqueia, cai para modelo barato ou oferece recarga?
  - **Decisão:** bloqueia com alternativas (`402`, `code: 'INSUFFICIENT_BALANCE'`): oferece a faixa mais barata que o saldo livre cobre e, quando houver gateway (#10), recarga ou upgrade. O assinante que zerou recebe a cota diária do Free, que só paga modelos do Free; custa no máximo ~US$ 0,32/mês por assinante e evita deixá-lo sem nada no MVP, que não tem gateway. Nunca troca de modelo sem avisar.
  - **Decisão (gatilho da cota do Free, #9):** o assinante recebe a cota quando o saldo livre do plano (franquia + recarga − reservado) não cobre o pior caso da mensagem com o modelo do Free mais barato, ou seja, quando não dá para enviar nada. Esperar o saldo chegar a exatamente zero deixaria a pessoa presa num `402` sem alternativa por causa de frações de ponto.
  - **Decisão (período da cota do Free, #9):** a cota vale no mesmo dia em que o saldo zera e completa o saldo livre até a cota do Free do dia (`plans/free.allowanceNanoUsd`, 30 pontos). Ela expira no fim do dia (`America/Sao_Paulo`) e, se o saldo do plano continuar zerado, completa de novo no dia seguinte. A sobra da cota de outro dia não conta como saldo do plano no gatilho.
  - **Registro (como a cota é guardada, #9):** a cota fica num saldo separado do pago, `freeQuotaMicropoints` na carteira e parte `freeQuotaMicropoints` nos lançamentos (o ledger continua batendo com a carteira). Ela entra como lançamento `allowance` com `source: 'free_quota'` (a franquia do plano leva `source: 'plan'`) e id único `allowance-free-AAAA-MM-DD`, então envios simultâneos creditam uma vez só e a cota não se repete no mesmo dia, mesmo depois de gasta. A restrição vem da origem do saldo, não de marca nem de dia: reserva de modelo das faixas do Free pode usar a cota (e o acerto a debita primeiro); reserva de outro modelo só conta o saldo pago e recebe `402 INSUFFICIENT_BALANCE` com as alternativas do Free que cabem. Se `plans/free` não puder ser lido, não há cota: o envio do assinante segue normalmente quando o saldo pago cobre a mensagem e, quando precisaria da cota ou da concessão, falha fechado com `503 PLAN_UNAVAILABLE`, sem reservar nem chamar a OpenRouter. A carteira guarda o dia da última cota em `freeQuotaPeriodId` só para a interface avisar que a pessoa está usando a cota diária do Free; a renovação mensal do plano completa a franquia cheia e tira essa marca. A sobra da cota de um dia continua só para modelos do Free e é completada até a cota na próxima concessão.
  - **Registro (recarga e cota do Free):** a recarga só existe com o gateway (#10). Quando existir, ela terá prioridade sobre a cota e tirará a marca da carteira.
  - **Decisão (#92, opção A da Bússola):** quando o assinante Plus ou Pro fica sem saldo do plano e da recarga (o gatilho da cota acima), o catálogo e o seletor passam aos três modelos do Free e o envio aceita só eles; a cota paga só esses modelos. Com crédito do plano ou recarga, voltam os modelos do plano, e a sobra da cota fica guardada sem pagar modelo do plano. Modelo fora do conjunto ativo recebe `403 MODEL_NOT_IN_PLAN`, antes de qualquer checagem de imagem ou contexto, e a tela recarrega o catálogo mantendo a marca escolhida quando ela existe no conjunto novo.
  - **Decisão (#92, revisão do Prumo e da Bússola):** o assinante passa aos modelos do Free quando o saldo pago não cobre o pior caso da menor mensagem no modelo mais barato do próprio plano, com o `max_tokens` do plano (não o do Free, que travaria quem tem saldo para o Free mas não para o plano). Nesse conjunto, com a sobra paga ou com a cota diária, valem o `max_tokens` e o contexto do Free. A sobra paga é gasta nos modelos do Free até ficar abaixo do pior caso deles, e então o gatilho da cota acima concede a cota diária. O catálogo diz o motivo (`freeModels`: `paid_leftover` ou `free_quota`) e a tela mostra um aviso para cada caso: "Seu saldo não cobre mais os modelos do seu plano. Os modelos do Free seguem disponíveis com o saldo restante e a cota diária do Free." com sobra paga, e "Seu saldo do plano acabou. Você está usando a cota diária do Free, que só paga modelos do Free e renova todo dia." sem ela.
- [x] Recarga avulsa expira? Em quanto tempo?
  - **Decisão:** não expira e é consumida depois da franquia. É a regra mais simples no ledger (sem lotes nem job de expiração); a variação cambial já é absorvida pelo fator pontos/USD, e expirar crédito pago exigiria revisão jurídica (#12).
  - **Decisão (recarga no Free):** o Free pode comprar recarga, que só existe depois do gateway (#10). A cota diária do Free continua igual e a recarga é consumida depois dela, com o mesmo saldo separado por origem (`franchisePoints` e `topupPoints`) dos planos pagos.

## 3. Planos

Opções avaliadas em [`opcoes-bloco-3-planos.md`](opcoes-bloco-3-planos.md); opções das pendências em [`opcoes-bloco-3-pendentes.md`](opcoes-bloco-3-pendentes.md).

- [x] Quais modelos cada plano acessa e quem decide o catálogo?
  - **Decisão:** escada por faixa: Free só no Básico, Plus no Básico e no Padrão, Pro nas quatro faixas (raciocínio só em Avançado e Premium, decidido no bloco 1). Planos: Free R$ 0, Plus R$ 29,90 e Pro R$ 89,90. O catálogo fica no Firestore: `models/{id}` com preço em nano-USD, faixa, contexto e `supportsReasoning`, atualizado pela `sincronizarModelos` diária a partir de `GET /api/v1/models`; `plans/{id}` com preço, faixas liberadas, `max_tokens`, limite de contexto, anexos e franquia. Preço de modelo e de plano mudam por documento, sem deploy; a faixa é derivada dos tetos do spike (1.000 / 5.000 / 20.000 µUSD por mensagem típica) e modelo de raciocínio é forçado para Avançado/Premium. Como o fator pontos/USD ainda não tem valor, a franquia fica em US$ de inferência: a meta de 40% do valor depois de impostos e gateway dá ≈ US$ 1,88/mês no Plus e ≈ US$ 5,66/mês no Pro (premissas: câmbio R$ 5,40/US$, imposto 6%, gateway 4% e os 5,5% da OpenRouter embutidos).
  - **Decisão (custo indicativo, #9):** o seletor mostra, para cada modelo, "~N pontos" por mensagem: o custo da **mensagem típica** do spike (1.000 tokens de entrada e 500 de saída) no preço do modelo, convertido pelo fator pontos/USD vigente e arredondado para cima. É só indicação: a cobrança continua pelo custo real.
  - **Decisão (#92, lista por marca):** o seletor mostra uma entrada por marca (Claude, GPT e Gemini), com o ícone do provedor e o custo indicativo, sem nome técnico nem itens travados de planos superiores. Cada plano liga as marcas a modelos fixos (`plans/{planId}.models`): Free com Gemini 2.5 Flash Lite, GPT-4.1 Nano e Claude Haiku 5.5; Plus com Claude Haiku 5.5, GPT-4.1 Mini e Gemini 3.1 Flash Lite; Pro com Claude Opus 5.5, GPT-6.3 Astra (decisão do Vinicius, no lugar do 6.2, com o mesmo preço) e Gemini 4 Neon. Substitui a escada por faixa no seletor e no envio; a faixa do modelo segue só para a regra de raciocínio.
  - **Decisão (`max_tokens` por plano):** Free 1.024, Plus 2.048 e Pro 8.192 tokens de saída, incluindo raciocínio (opção B de [`opcoes-bloco-3-pendentes.md`](opcoes-bloco-3-pendentes.md#35-max_tokens-da-resposta-por-plano)). O custo do mês é limitado pela franquia; 1.024 cobre uma resposta típica no Free e 8.192 dá folga ao raciocínio no Pro, com a pior saída abaixo de 6% da franquia nos modelos medidos.
  - **Decisão (limite de contexto por plano):** Free 4 mil, Plus 16 mil e Pro 64 mil tokens de entrada (opção A); o limite efetivo é o menor entre o do plano e o do modelo. No Plus, a recomendação era 32 mil: 16 mil faz a mensagem com contexto cheio custar ≈ 2,1% do mês (contra 3,6%), em troca de menos memória da conversa. O Pro pode subir para 128 mil sem deploy quando o teto por mensagem do bloco 1 tiver valor.
  - **Decisão (anexos por plano):** sem anexos no MVP em nenhum plano (opção A), como no ADR 0001; o chat só aceita texto e não lê campo de anexos em `plans/{id}`, e os valores ficam para o bloco 7.
  - **Decisão (cota diária do Free):** 30 pontos por dia (opção B), ≈ 30 mensagens típicas do Básico; é a base das contas dos blocos 2, 3 e 6 e dá um teste real do produto. **Ressalva:** no pior caso, o Plus que esgota a franquia e usa a cota do Free por 30 dias chega a **41,9% do preço**, acima da meta de 35% a 40%; o valor é um campo de `plans/free` e pode mudar sem deploy depois de medir o uso real.
  - **Pendente:** o código da #9 ainda não bate com essas decisões (valores do seed, cota do Free ao assinante que zerou, campo de anexos); ver [Pendências de código](opcoes-bloco-3-pendentes.md#pendências-de-código). O fator pontos/USD foi definido na #7 (bloco 1: 2857 pontos/USD).
- [x] Plano anual com desconto?
  - **Decisão:** sim, 1 mês grátis (12 meses pelo preço de 11; 8,3%), com a mesma franquia mensal e pagamento único, quando o gateway existir (bloco 5). A inferência fica em 43,6% da receita do anual, 3,6 p.p. acima da meta de 40%, coberto pelo caixa antecipado e pela retenção; 2 meses grátis levariam a 48% ou exigiriam franquia 17% menor.
  - **Pendente:** reembolso e cancelamento proporcional do anual (bloco 5, #12) e se a troca de plano no anual acontece só na renovação.
- [x] Teste grátis (exige cartão?)
  - **Decisão:** não há teste grátis; o Free é o teste, com a cota diária do bloco 2. Custo de aquisição zero e nenhum risco de abuso antes do antiabuso do bloco 6 (#8). Um teste de 7 dias no Plus custaria até ≈ R$ 2,51 por conta (7/30 da verba de inferência) sem receita, e a versão com cartão só existe depois do gateway (#10).
- [x] Upgrade, downgrade e proporcional no meio do ciclo.
  - **Decisão:** upgrade imediato com proporcional: cobra a diferença dos dias restantes e libera a franquia proporcional (Plus → Pro no dia 15: R$ 30,00 e metade da franquia do Pro); downgrade vale no próximo ciclo, sem reembolso. O ledger ganha um segundo id de `allowance` no ciclo (`allowance-<cicloId>-upgrade-<n>_allowance`), sem tipo novo. Sem gateway (#10), a troca de plano só acontece na renovação.

## 4. Dados e privacidade

Opções avaliadas em [`opcoes-bloco-4-dados-privacidade.md`](opcoes-bloco-4-dados-privacidade.md).

- [x] Por quanto tempo guarda o histórico? O usuário pode apagar tudo?
  - **Decisão:** enquanto a conta estiver ativa; após 12 meses sem uso, aviso com 30 dias de antecedência e expurgo do histórico. O usuário pode apagar uma conversa na hora e a conta inteira de forma imediata e definitiva: exclusão em cascata do perfil (`users/{uid}`), das conversas e mensagens e da carteira; só o ai-chat encerra a sessão (no aparelho em uso). O ledger financeiro é mantido **sem conteúdo** (valor, modelo, tokens e data), por obrigação legal. Cópias de backup expiram na janela do PITR (até 7 dias), e a política declara esse prazo.
  - **Por quê:** preserva o produto para quem usa, limita o passivo de contas abandonadas com um critério objetivo e atende o direito de eliminação sem lixeira.
  - **Decisão (login compartilhado, #8):** a exclusão apaga só os dados do ai-chat e **não apaga o usuário do Firebase Auth**. O login vive no Auth do projeto `javitech-8797d`, compartilhado com outros apps do dono (ADR 0001); apagá-lo tiraria o acesso da pessoa a esses apps. O telefone vinculado ao login para o plano Free (bloco 6) também fica no Auth. As sessões **não** são revogadas: `revokeRefreshTokens` desconectaria a pessoa de todos os apps do Auth compartilhado. Só o web do ai-chat faz o `signOut` local; a API continua validando cada ID token com checagem de revogação (`verifyIdToken(token, true)`). Quem voltar com o mesmo login entra como usuário novo do ai-chat: novo aceite dos termos e da política, sem recarga nem histórico. A franquia do período em que a conta foi excluída **não** volta no recadastro: ela só é liberada no período seguinte (o lançamento `allowance` do período é único por uid e sobrevive à exclusão, sem dado pessoal). Na exclusão, um lançamento `account_closure` zera franquia e recarga, para o ledger continuar batendo com a carteira. O perfil novo ganha um `accountEpoch`, e as rules só deixam ler o ledger criado depois dele, então o recadastro não vê os lançamentos da conta anterior. A exclusão é recusada (`409 ACCOUNT_DELETION_BLOCKED`) enquanto houver mensagem em andamento ou custo a acertar, e exige login recente (até 5 minutos, `401 RECENT_LOGIN_REQUIRED`), com reautenticação pelo provedor do login. Se a exclusão falhar depois de apagar perfil e carteira, o marcador `accountDeletions/{uid}` (gravado na mesma transação, só com o uid e a data) fica até as conversas serem apagadas: enquanto ele existir, o recadastro e o chat respondem `409 ACCOUNT_DELETION_PENDING`, e repetir a exclusão ou a rodada agendada `completeAccountDeletions` (uma vez por semana, domingo às 04:30 de Brasília, desde a #87; antes a cada 10 minutos) conclui o que faltou, o que pode levar até uma semana.
  - **Pendente:** base legal da retenção e prazo de guarda do ledger financeiro (revisão jurídica, #12).
- [x] Usa as conversas para treino? (Provavelmente não; pode virar argumento de venda.)
  - **Decisão:** não. As conversas não são usadas para treinar nem ajustar modelos, e ninguém lê o conteúdo por padrão; o acesso fica restrito a obrigação legal e segurança, registrado e auditado. A promessa aparece na tela de privacidade, no onboarding, nos termos e no material comercial ("Suas conversas não são usadas para treinar modelos"), com ressalva para a triagem de CSAM e para a retenção de segurança dos provedores.
  - **Por quê:** é a promessa mais forte e a única que não depende de pipeline de dados; o filtro de provedores do item seguinte sustenta a frase.
  - **Pendente:** texto final da cláusula e das ressalvas (revisão jurídica, #12).
- [x] Política de retenção dos provedores via OpenRouter: filtrar só os que não retêm ou não treinam com os dados?
  - **Decisão:** ZDR com Safety Retention permitida: `provider.zdr: true` e `data_collection: "deny"` por requisição, com a exceção de Safety Retention ligada (Google pode reter até 90 dias prompts sinalizados, sem treino); endpoint que exige revisão humana (`aws_review`) fica fora. Lista inicial: Azure, Amazon Bedrock, Google Vertex, DeepInfra e Together; Groq, Fireworks, Mistral, xAI, Nebius, Parasail, Baseten, CoreWeave e Cloudflare entram como candidatos até a conferência do DPA; OpenAI e Anthropic first-party ficam fora do ZDR estrito, e modelos `:free` ficam fora. Revisão mensal junto do fator pontos/USD: o endpoint ZDR ainda existe, a política ainda não treina, a retenção é de no máximo 30 dias (Google até 90) e o contrato cobre LGPD e transferência; o que sair da política é removido do roteamento. A lista fica em configuração e a `sincronizarModelos` grava a política por endpoint, sem deploy.
  - **Por quê:** mantém Gemini e o catálogo sem abrir mão do "não treinamos"; o ZDR estrito derrubaria Gemini e Claude Fable 5.2.
  - **Pendente:** DPA com a OpenRouter, contratos dos provedores candidatos e revisão jurídica da transferência internacional (art. 33).
- [x] LGPD: base legal, exportação e exclusão de dados, encarregado.
  - **Decisão:** exportação em autoatendimento (JSON), com limite de uso e link temporário; exclusão de conta imediata e definitiva dos dados do ai-chat (o login compartilhado do Auth fica, ver acima), com o ledger financeiro sem conteúdo; encarregado interno no MVP, com canal publicado na política e no app.
  - **Por quê:** atende acesso/portabilidade e eliminação sem fila de suporte, e o encarregado interno basta no MVP.
  - **Pendente (revisão jurídica, não decidido):** base legal (contrato + legítimo interesse + obrigação legal, com dado sensível à parte), transferência internacional (art. 33), enquadramento como agente de pequeno porte e forma do encarregado, comunicação de incidente (art. 48) e retenção do ledger financeiro.

## 5. Cobrança

- [ ] Gateway (Stripe, Asaas, Mercado Pago, Pagar.me) e meios de pagamento (Pix, cartão, boleto).
  - **Decisão:**
- [ ] Falha de pagamento: carência de quantos dias antes de rebaixar a conta?
  - **Decisão:**
- [ ] Cancelamento: acesso até o fim do ciclo? Reembolso, em quais casos?
  - **Decisão:**
- [ ] Nota fiscal, regime tributário e CNPJ.
  - **Decisão:**

## 6. Abuso e limites

Opções avaliadas em [`opcoes-bloco-6-abuso-e-limites.md`](opcoes-bloco-6-abuso-e-limites.md).

- [x] Rate limit por usuário e por IP.
  - **Decisão:** limites por plano, folgados para uso humano, com o IP só como rede de segurança (opção B): mensagem Free 10/min e 100/h, Plus 20/min, Pro 30/min, 2 streams; por IP (IPv6 agregado por `/64`) 120 mensagens/min e 5 cadastros/hora e 20/dia. Os valores ficam no documento `config/rateLimits` (limites de mensagem por plano dentro dele, mais os de IP e cadastro), com padrão no código quando o documento falta ou é inválido, e mudam sem deploy; implementado na #8, com `429 RATE_LIMITED`. Quando o catálogo de planos existir no código (#10), mover os limites de mensagem para `plans/{id}` fica como opção, sem decisão.
  - **Por quê:** o pior gasto por conta é a franquia, não o rate limit; limites folgados não derrubam quem está atrás de CGNAT, o plano pago anda mais rápido e o DOD da #8 é atendido com o desvio do login (abaixo).
  - **Recuperação de senha e reenvio da verificação (#8):** passam pela `chatApi` (`POST /auth/password-reset` e `POST /auth/verification-email`), com limite por IP e por e-mail normalizado (guardado só como HMAC): 3 por hora por e-mail e 10 por hora por IP em cada fluxo, em `config/rateLimits.authEmail`. Quem envia o e-mail é o próprio Firebase (`accounts:sendOobCode` chamado com a conta de serviço das Functions, sem apiKey). A recuperação responde igual exista ou não o e-mail. O reenvio usa só o login do token verificado.
  - **Desvio do DOD da #8 (login):** o login fica só com a proteção do próprio Firebase Auth. Passar o login pela `chatApi` exigiria liberar um papel IAM (criação de custom token) no projeto compartilhado `javitech-8797d`. Além disso, todo login chegaria ao Firebase pelo IP de saída das Functions, e a proteção por IP do Firebase passaria a tratar todo mundo como um só, com risco de bloquear o login de todos. Possível evolução: limitar o login por conta e por IP exige subir o `javitech-8797d` (compartilhado) para Identity Platform ou mudar o fluxo de login.
  - **Limitação:** a apiKey do web é pública, então alguém ainda pode chamar o Firebase direto e pular o nosso limite de recuperação e reenvio; nesse caso vale a proteção do próprio Firebase. Fechar isso de vez exigiria blocking functions do Identity Platform no Auth compartilhado, o que ficou de fora.
- [x] Múltiplas contas para burlar o Free: verificação por e-mail, telefone ou outra?
  - **Decisão:** e-mail verificado (normalizado) + telefone verificado por SMS (opção B), só `+55`, com limite de reenvio, pelo Firebase Phone Auth, com o telefone vinculado ao usuário no Firebase Auth compartilhado (`javitech-8797d`); o Firebase já impede o mesmo número em duas contas do projeto.
  - **Ressalvas:** exige o plano Blaze no projeto; o telefone fica vinculado à conta da pessoa em todos os apps do projeto; custo de US$ 0,02 por SMS, cerca de R$ 0,13 por cadastro, com 10 SMS grátis por dia; sem Identity Platform, o limite é de 3.000 SMS/dia, suficiente para o MVP.
  - **Por quê:** cada conta Free falsa passa a custar um chip; o SMS custa de ≈ US$ 0,02 a ≈ US$ 0,12 por cadastro com reenvios (R$ 0,12 a R$ 0,68, PTAX de 02/12/2026), menos que um mês de Free no teto (≈ US$ 0,32), conforme a [seção de custo do SMS](opcoes-bloco-6-abuso-e-limites.md#custo-do-sms-de-verificação-no-brasil-consulta-de-03122026).
  - **Pendente:** base legal do telefone, inclusive o uso do número vinculado no Auth compartilhado pelos outros apps (revisão jurídica, #12). A recomendação técnica de manter o telefone só no ai-chat com HMAC no Firestore não foi seguida (ver a [análise](opcoes-bloco-6-abuso-e-limites.md#onde-verificar-o-telefone-auth-compartilhado-ou-só-no-ai-chat)).
- [x] Uso por automação ou revenda de acesso: proibido nos termos?
  - **Decisão:** sim (opção A): conta pessoal e intransferível, uso só pela interface, sem revenda, sem compartilhamento de senha e sem script; detecção passiva por metadados (sem ler conteúdo) e aplicação gradual (aviso → limite menor → suspensão).
  - **Por quê:** dá base contratual para suspender revenda e compartilhamento, que trazem risco de carga na chave única e de responsabilidade por terceiros, sem ler conversa.
  - **Pendente:** texto da cláusula (#12) e App Check na `chatApi`.
- [x] Moderação de conteúdo: o que bloqueia e o que só registra.
  - **Decisão:** só a moderação da OpenRouter (inclusive a triagem de CSAM) e dos provedores (opção A); o `403` de moderação libera a reserva e responde `code: 'CONTENT_BLOCKED'` com mensagem em pt-BR; o log de moderação nunca leva conteúdo.
  - **Por quê:** custo e latência zero e nenhum envio de conteúdo a mais ninguém; a CSAM já está coberta. O custo é a moderação inconsistente entre modelos, quase nula no Free.
  - **Pendente:** ação na conta por categoria quando o provedor sinaliza (contador sem conteúdo).
- [x] Guardrails semânticos com resposta retida (#57, sobre a política da #52 e o spike #56).
  - **Decisão:** gatilho local amplo de suspeita na entrada (contexto inteiro) e na resposta inteira; o classificador `openai/gpt-oss-safeguard-20b` (só Amazon Bedrock, ZDR, sem fallback) roda **só na etapa marcada**; política no prompt de sistema do gerador em todo envio; resposta inteira retida e verificada antes da entrega (sem streaming progressivo); comparador local de valores protegidos em tudo. Falha, timeout ou resposta inválida do classificador exigido bloqueiam (falha fechada). Detalhes em [`guardrails-seguranca.md`](guardrails-seguranca.md).
  - **Custo:** o produto absorve todo o custo do classificador, inclusive recusas e falhas; nada é debitado do usuário. A geração principal mantém a cobrança e a conciliação de sempre, exceto pelos tokens da política de sistema do gerador (459 tokens estimados): o produto também os absorve, fora da reserva e do débito do usuário, mas eles contam no limite de contexto.
  - **Limites decididos pelo dono:** timeout de 8.000 ms e teto de 1.024 tokens de saída por classificação (raciocínio `low`); política + contexto + `max_tokens` do plano ≤ 32.000 tokens para toda mensagem; recusas, falhas e cancelamentos contam no limite de 5 em 10 minutos (janela móvel) ou 20 no dia; no máximo 2 classificações por tentativa; gasto de segurança por usuário e dia de US$ 0,05 (Free), US$ 0,20 (Plus) e US$ 0,50 (Pro); teto global de US$ 10 por dia (ou o limite da chave dedicada, se menor), com alertas em 50% e 80%. Dia contado no fuso de Brasília (`America/Sao_Paulo`), com reset à meia-noite; o reset da chave no provedor, em UTC, é só rede de segurança. Os nomes Básico e Padrão do relatório viraram Plus e Pro.
  - **Risco aceito pelo dono:** pedido proibido que o gatilho não marcar não passa pelo classificador e chega ao gerador; na saída, texto não marcado também não é classificado. A resposta inteira continua retida e passa pelo comparador local antes de chegar ao usuário, e a política no prompt vale sempre. O gatilho não é cobertura universal.
  - **Pendente:** chave dedicada com limite no provedor e `config/safety` antes do deploy; reexecução do corpus, avaliação com 100+ casos de outra pessoa e medição de custo e latência no ambiente de validação; revisão de `docs/juridico` para o tratamento de conteúdo pelo classificador.

## 7. Funcionalidades e custo

Cada uma tem custo próprio: upload de arquivos e imagens, busca na web, geração de imagem, memória, projetos, compartilhamento de chat.

- [ ] Quais entram em qual plano?
  - **Decisão (#83, só anexo de imagem):** anexar imagem no chat vale em todos os planos, Free incluso. Uma imagem por mensagem, PNG, JPEG ou WebP de até 10 MB; o navegador reduz para 1.568 px no lado maior e recomprime, e a API recusa acima de 700 KB. Pode enviar só a imagem, sem texto. A imagem aparece no histórico e é reenviada ao modelo nas mensagens seguintes da conversa. Só modelos com `image` em `inputModalities` aceitam imagem.
  - **Decisão (#92):** a conversão de imagem em texto para modelos sem visão (#85) foi removida. A imagem vai direto ao modelo com `image` em `inputModalities`; os demais recusam com `422 IMAGE_NOT_SUPPORTED`, e a tela avisa e bloqueia o envio. Anexos salvos com descrição durante a #85 seguem abrindo; o campo é ignorado, sem migração.
  - **Decisão:** as demais funcionalidades (arquivos não-imagem, busca na web, geração de imagem, memória, projetos, compartilhamento) seguem pendentes.
- [ ] Quais consomem crédito extra?
  - **Decisão (#83, só anexo de imagem):** nenhum crédito extra. A imagem é cobrada pelo custo real que a OpenRouter devolve, como o resto da mensagem; a reserva de pior caso soma um teto de 3.000 tokens por imagem e o preço por imagem do modelo, quando houver.
  - **Risco aceito pelo dono (#83):** o classificador é só texto, então o conteúdo da imagem não passa pela verificação de entrada. Com imagem no contexto, a resposta é sempre classificada (ver [guardrails](guardrails-seguranca.md)).

## 8. Operação e risco

- [ ] Saldo da OpenRouter: alerta, recarga automática e o que acontece se zerar (todos os usuários caem juntos).
  - **Decisão:**
- [ ] Fallback quando um provedor ou modelo fica indisponível.
  - **Decisão:**
- [ ] Mudança de preço dos modelos: como repassar sem quebrar a margem.
  - **Decisão:**
- [ ] Limite de gasto diário global, como freio de emergência.
  - **Decisão:**

## 9. Jurídico

- [ ] Termos de uso, política de privacidade e política de uso aceitável.
  - **Decisão:**
- [ ] Aviso de que respostas de IA podem errar.
  - **Decisão:**
- [ ] Responsabilidade sobre o conteúdo gerado.
  - **Decisão:**

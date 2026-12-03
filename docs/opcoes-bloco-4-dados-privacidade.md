# Opções para o bloco 4: dados e privacidade (issue #6)

Material de apoio para as quatro decisões do bloco 4 de
[`regras-de-negocio-chat-ia.md`](regras-de-negocio-chat-ia.md). As quatro foram
**decididas** em 02/12/2026 e estão registradas no bloco 4 do documento de
regras; este arquivo fica como registro das opções avaliadas e das fontes. Cada
item traz 2 ou 3 opções com prós, contras e impacto nas issues #8 (autenticação)
e #12 (termos).

> **Isto não é parecer jurídico.** O que depende de interpretação da LGPD está
> marcado como **revisão jurídica** e precisa passar por advogado antes de
> virar termo, política ou fluxo. As fontes estão citadas ao longo do texto e
> listadas no fim.

## Base usada (e o que falta)

Fontes lidas: blocos 1 a 3 do documento de regras, o
[ADR 0001](adr/0001-stack-e-arquitetura.md), o
[spike da OpenRouter](spikes/openrouter.md) e a documentação pública da
OpenRouter e dos provedores (links no fim).

Fatos que sustentam as opções:

| Fato | O que é | Fonte |
| --- | --- | --- |
| Camadas de política da OpenRouter | **ZDR** (sem armazenamento rotineiro), **Safety Retention** (pode reter para prevenir abuso, sem treinar) e **Retention and Training** (pode reter e treinar) | [ZDR](https://openrouter.ai/docs/guides/features/zdr.md) |
| Controles por requisição | `provider.zdr: true` só usa endpoints ZDR; `provider.data_collection: "deny"` exclui quem armazena; há ajuste por conta, por grupo de modelos e por guardrail | [Provider routing](https://openrouter.ai/docs/guides/routing/provider-selection.md), [ZDR](https://openrouter.ai/docs/guides/features/zdr.md) |
| Safety Retention do Google | Gemini via Vertex pode reter prompts sinalizados por até 90 dias, sem treinar; para ZDR estrito é preciso excluir esses endpoints | [ZDR](https://openrouter.ai/docs/guides/features/zdr.md#google-safety-retention) |
| Exceção de CSAM | A partir de 27/10/2026 a OpenRouter triagem todo tráfego, inclusive ZDR, e pode reter conteúdo sinalizado como CSAM para revisão e obrigação legal | [Anúncio](https://openrouter.ai/blog/announcements/csam-screening), [ZDR](https://openrouter.ai/docs/guides/features/zdr.md) |
| OpenRouter não treina | "OpenRouter does not use your Inputs or Outputs for model training." Os provedores têm políticas próprias; a OpenRouter exige conformidade contratual, mas o termo do provedor governa o uso independente | [Privacidade da OpenRouter](https://openrouter.ai/privacy) |
| OpenRouter e transferência | Dados podem ir para os EUA e outros países; para API/enterprise existe DPA. Não há roteamento in-region no Brasil (só EUA e UE, planos Business/Enterprise) | [Privacidade](https://openrouter.ai/privacy), [ZDR](https://openrouter.ai/docs/guides/features/zdr.md) |
| Fable 5.2 sem ZDR | Na lista consultada em 02/12/2026, o modelo de topo do spike (`anthropic/claude-fable-5.2`) não tem nenhum endpoint ZDR; no Bedrock ele exige `aws_review` (retenção de até 30 dias e possível revisão humana da AWS) | [Endpoints ZDR](https://openrouter.ai/api/v1/endpoints/zdr), [Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) |
| Gemini sem ZDR estrito | Na mesma consulta, modelos Gemini servidos pelo Vertex aparecem na lista ZDR **apenas** como Safety Retention; no modo ZDR estrito ficam indisponíveis | [Endpoints ZDR](https://openrouter.ai/api/v1/endpoints/zdr) |
| Bedrock | `data_retention_mode: none` é ZDR; `aws_review` retém até 30 dias com revisão da AWS e não compartilha com o provedor | [Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html) |
| Anthropic API | Entradas e saídas apagadas em até 30 dias; ZDR por acordo; violações de uso podem reter por até 2 anos | [Anthropic](https://privacy.anthropic.com/en/articles/7996866-how-long-do-you-store-personal-data) |
| OpenAI | Não treina em dados de API por padrão; retenção para abuso e ZDR para contas aprovadas | [OpenAI](https://openai.com/enterprise-privacy/) |
| Google Vertex | Não treina sem permissão; logging de abuso e cache conforme o produto | [Google](https://cloud.google.com/vertex-ai/generative-ai/docs/data-governance) |
| DeepInfra | "We will not store, sell, or train using this data unless we have your explicit consent"; dados de conta removidos 30 dias após exclusão | [DeepInfra](https://deepinfra.com/privacy) |
| Together | Não treina sem opt-in; ZDR configurável; DPA disponível | [Together](https://www.together.ai/privacy) |
| Groq | Dados de cliente são regidos pelo Services Agreement/DPA, não pela política pública do site | [Groq](https://groq.com/privacy-policy/) |

**O que não existe e não foi inventado:** alíquota e regime tributário (bloco
5), contrato/DPA com a OpenRouter, parecer jurídico, e a lista definitiva de
provedores (a política muda; a lista inicial abaixo é ponto de partida).

## 4.1 Por quanto tempo guarda o histórico? O usuário pode apagar tudo?

Duas decisões juntas: o prazo automático e o que "apagar tudo" significa.

### Retenção

#### Opção A: guardar enquanto a conta existir (sem prazo automático)

- **Prós:** o histórico é o produto; nada some sem o usuário pedir; nenhum job
  de expurgo.
- **Contras:** contraria necessidade e finalidade (LGPD art. 6º, III e I) e o
  término do tratamento quando a finalidade se esgota (art. 15, I; art. 16);
  aumenta o impacto de um vazamento; um usuário inativo há anos continua com
  dados guardados sem motivo declarado.
- **Impacto #8:** exclusão só sob demanda; nada a construir além disso.
- **Impacto #12:** a política precisa justificar retenção indefinida — difícil
  de sustentar. **Revisão jurídica.**

#### Opção B: prazo fixo por conta ativa (ex.: 24 meses desde a última mensagem)

- **Prós:** prazo claro e verificável; atende necessidade; simples de explicar
  ("guardamos por 24 meses"); reduz risco.
- **Contras:** apaga histórico de quem usa pouco e voltaria depois; exige job
  de expurgo e aviso prévio; pode surpreender quem espera "para sempre".
- **Impacto #8:** job agendado (Firestore TTL ou `expurgarHistorico`), aviso por
  e-mail antes, e exclusão em cascata.
- **Impacto #12:** tabela de retenção na política; base legal da conservação.

#### Opção C: enquanto ativa, com expurgo após 12 meses de inatividade (recomendada)

- **Prós:** preserva o produto para quem usa; limita o passivo de contas
  abandonadas; o critério (inatividade) é objetivo e fácil de explicar; o
  usuário ativo pode apagar quando quiser.
- **Contras:** precisa de job de inatividade, aviso e definição de "inatividade"
  (login? mensagem?); um usuário que só lê não gera mensagem.
- **Impacto #8:** job diário, e-mail de aviso 30 dias antes, exclusão em cascata
  ao fim do prazo.
- **Impacto #12:** "guardamos seu histórico enquanto sua conta estiver ativa;
  após 12 meses sem uso, avisamos e apagamos".

**Recomendação: C**, com o prazo de inatividade em 12 meses e aviso de 30 dias.
É o melhor equilíbrio entre produto e necessidade; B é o fallback se o negócio
quiser um prazo fixo.

### Exclusão total pelo usuário

#### Opção A: exclusão imediata e definitiva (recomendada)

- **Prós:** atende o direito de eliminação (art. 18, VI) sem fricção; "apagar
  tudo" apaga de verdade; sem janela de recuperação para dados que o usuário
  quis remover.
- **Contras:** erro do usuário é irreversível; exige confirmação forte e
  exclusão recursiva das subcoleções (`conversations/{id}/messages`), do Auth e
  da carteira, com o ledger financeiro preservado sem conteúdo.
- **Impacto #8:** endpoint autenticado de exclusão, confirmação por e-mail ou
  senha, `deleteUser` no Auth, cascata em transação/recursive delete, revogação
  de tokens, e PITR/backup: os dados podem sobreviver até 7 dias na janela do
  PITR (uma exportação agendada, se existir, precisa de prazo próprio) —
  declarar isso na política.
- **Impacto #12:** "a exclusão é imediata; cópias de backup expiram em até 7
  dias".

#### Opção B: exclusão com janela de 30 dias (lixeira)

- **Prós:** protege contra exclusão por engano; dá tempo de arrependimento.
- **Contras:** o dado continua lá por 30 dias, contra a expectativa de "apagar
  tudo"; exige estado `excluindo` e job; a política precisa dizer "some em até
  30 dias".
- **Impacto #8:** soft delete, bloqueio de leitura, job de expurgo, aviso.
- **Impacto #12:** prazo de exclusão explícito.

#### Opção C: anonimizar em vez de apagar

- **Prós:** preserva estatísticas e o ledger; mantém integridade referencial.
- **Contras:** anonimização reversível não é anonimização (art. 12); conversa
  sem vínculo com o usuário ainda é conteúdo pessoal se identificável pelo
  texto; não atende "apagar tudo" na percepção do titular.
- **Impacto #8:** job de anonimização, remoção de `uid` e de metadados.
- **Impacto #12:** a política teria de explicar que "apagar" não apaga.

**Recomendação: A**, com exclusão em cascata e o ledger financeiro mantido
**sem conteúdo** (só valor, modelo, tokens e data), por obrigação legal
(art. 7º, II e art. 16, I). A janela de backup do PITR (até 7 dias) entra na
política. Exclusão de conta é diferente de exclusão de uma conversa: a conversa
some na hora; a conta apaga tudo, inclusive o login.

## 4.2 Usa as conversas para treino?

### Opção A: nunca treinar, nem revisar conteúdo (recomendada)

- **Prós:** é a promessa mais forte e a mais fácil de provar; vira argumento
  comercial e diferencial contra concorrentes; reduz risco LGPD; não exige
  consentimento para treino.
- **Contras:** abre mão de melhoria por dados reais e de revisão manual de
  qualidade; a moderação por abuso/obrigação legal ainda pode exigir acesso
  pontual (e precisa estar ressalvada); o suporte não pode ler a conversa sem
  pedido do usuário.
- **Impacto #8:** nenhum toggle; a moderação precisa de acesso excepcional
  auditado; não há coleta de consentimento.
- **Impacto #12:** cláusula "não usamos suas conversas para treinar"; ressalva
  de obrigação legal e segurança; o material comercial pode usar a frase.

### Opção B: nunca treinar, mas revisar amostras para qualidade e abuso

- **Prós:** permite melhorar prompts, detectar abuso e corrigir respostas
  ruins; ainda sustenta "não treinamos".
- **Contras:** "revisão humana" assusta e precisa ser explicada; acesso a
  conteúdo por funcionário exige controle, registro e base legal; aumenta o
  risco de vazamento interno.
- **Impacto #8:** trilha de auditoria de acesso, perfis restritos, possivelmente
  anonimização antes da revisão.
- **Impacto #12:** a política precisa dizer quem revisa, com que frequência e
  com qual base legal; o material comercial não pode dizer "ninguém lê".

### Opção C: opt-in por conversa, desligado por padrão

- **Prós:** dá ao usuário escolha real e pode acelerar melhoria com quem
  autoriza; é o modelo de consentimento da LGPD (art. 7º, I e art. 8º).
- **Contras:** quase ninguém liga; exige registro de consentimento, revogação,
  remoção do conjunto de treino e um pipeline de dados; aumenta o escopo de
  privacidade e o custo.
- **Impacto #8:** toggle por conversa/conta, registro de consentimento e
  revogação, exclusão do dataset.
- **Impacto #12:** cláusula de consentimento específica, não genérica.

**Recomendação: A.** É a promessa que o produto quer fazer e a única que não
depende de pipeline de dados. Se o dono quiser revisão de qualidade, B com
amostragem mínima, anonimização e registro; C só se houver um motivo comercial
claro.

**Como a promessa aparece:** na tela de privacidade e no onboarding ("Suas
conversas não são usadas para treinar modelos"), nos termos (cláusula
específica), no material comercial e na resposta a "vocês leem minhas
conversas?". A frase só é verdadeira se: (a) nenhum provedor roteado treina nos
dados (ver 4.3); (b) não há fine-tuning; (c) ninguém lê conteúdo por padrão; (d)
a OpenRouter não usa os inputs para treino (a política dela diz que não). A
triagem de CSAM e a retenção de segurança dos provedores precisam ser
ressalvadas na política, sem quebrar a frase "não treinamos".

## 4.3 Política de retenção dos provedores via OpenRouter

O controle existe e é por requisição; a decisão é **quão estrito** ele é.

### Opção A: ZDR estrito (sem Safety Retention)

`provider.zdr: true`, configuração de conta em ZDR only, e nenhuma exceção de
Safety Retention.

- **Prós:** a maior garantia possível na OpenRouter; o catálogo só usa
  endpoints sem retenção rotineira; a promessa de privacidade fica fácil de
  defender.
- **Contras:** **perde os modelos Gemini** (via Vertex só há Safety Retention);
  **perde o Claude Fable 5.2** (não tem endpoint ZDR; no Bedrock exige
  `aws_review`); sobra menos catálogo e menos fallback; a exceção de CSAM
  continua existindo.
- **Impacto #8:** roteamento fixo com `zdr` e `allow_safety_retention_*`
  desligados; erro claro quando não há endpoint ZDR para o modelo.
- **Impacto #12:** a política pode dizer "não armazenamos prompts"; ainda
  precisa ressalvar CSAM e obrigação legal.

### Opção B: ZDR com Safety Retention permitida (recomendada)

`provider.zdr: true` com Safety Retention permitida (padrão da conta
self-serve), ou ZDR only para os grupos Anthropic/OpenAI e Safety Retention só
para Google.

- **Prós:** mantém Gemini (retenção de prompts sinalizados por até 90 dias, sem
  treino) e amplia o catálogo; a promessa "não treinamos" continua verdadeira;
  o fallback melhora.
- **Contras:** "não retemos" deixa de ser verdade para prompts sinalizados; a
  política precisa ser honesta ("provedores podem reter por até 90 dias para
  segurança, nunca para treino"); a revisão jurídica precisa aceitar essa
  retenção como legítima (abuso/segurança).
- **Impacto #8:** mesma configuração da A, com a exceção ligada para Google;
  registrar no log qual política foi aplicada.
- **Impacto #12:** texto de retenção por provedor e lista de subprocessadores.

### Opção C: só "não treina" (`data_collection: deny`, sem ZDR)

- **Prós:** maior catálogo e melhores preços; inclui OpenAI e Anthropic
  first-party (30 dias de retenção para abuso); menos modelos indisponíveis.
- **Contras:** não há garantia de não retenção; a política não pode dizer "não
  armazenamos"; mais exposição em caso de incidente; o claim vira só "não
  treinamos".
- **Impacto #8:** configuração mais simples.
- **Impacto #12:** política mais fraca; concorrentes usam isso como diferencial.

**Recomendação: B.** Entrega o catálogo que o produto precisa (Gemini, GPT,
Claude, open-weight) com a promessa de "não treino" intacta, ao custo de
declarar a retenção de segurança. A é a escolha se privacidade for o produto
principal — mas, com o catálogo do spike, custa Gemini e Fable 5.2. C não
sustenta o argumento de venda.

### Lista inicial de provedores

Critério aplicado: endpoint **ZDR** na lista pública da OpenRouter, política
própria sem treino, e contrato/DPA verificável. A lista é ponto de partida, não
allowlist eterna.

| Provedor | Situação | Observação |
| --- | --- | --- |
| Azure (OpenAI) | Entra | GPT com ZDR; OpenAI não treina em API por padrão |
| Amazon Bedrock | Entra | `data_retention_mode: none`; Fable 5.x exige `aws_review`, então fica fora do ZDR |
| Google Vertex | Entra (com Safety Retention) | Gemini com retenção de sinalizados até 90 dias, sem treino |
| DeepInfra | Entra | Política explícita de não armazenar/treinar sem consentimento |
| Together | Entra | ZDR configurável; não treina sem opt-in |
| Groq | Candidato | Endpoints ZDR, mas a política pública cobre o site; confirmar o DPA |
| Fireworks, Mistral, xAI, Nebius, Parasail, Baseten, CoreWeave, Cloudflare | Candidatos | Têm endpoint ZDR em modelos do catálogo; conferir contrato antes de liberar |
| OpenAI e Anthropic first-party | Fora do ZDR estrito | Retêm ~30 dias para abuso; só entram na opção C |
| Modelos `:free` | Fora | O spike mostrou `429` em 25 de 25 chamadas; não são confiáveis |

**Critério de revisão (mensal, junto do fator pontos/USD):**

1. O modelo ainda tem endpoint ZDR na API `/api/v1/endpoints/zdr`?
2. A política do provedor ainda diz que não treina? O DPA cobre LGPD e
   transferência internacional?
3. A retenção é ZDR ou, no máximo, Safety Retention (≤ 30 dias; Google até 90)?
4. O endpoint exige revisão humana (`aws_review`)? Se sim, fica fora.
5. Algum modelo mudou de faixa/preço e o endpoint ZDR sumiu? Remover do
   roteamento e avisar na interface.

Implementação: `sincronizarModelos` grava, por endpoint, a política
(`zdr`, `safety_retention`, `provider`) e `chatApi` monta `provider` com
`zdr`/`data_collection` por requisição; a lista fica em configuração, não em
código, para não exigir deploy. Teste que impede rotear para endpoint fora da
política.

## 4.4 LGPD: base legal, exportação, exclusão e encarregado

### Base legal

#### Opção A: contrato + legítimo interesse + obrigação legal (recomendada)

- Execução de contrato (art. 7º, V) para conta, conversas e histórico;
  legítimo interesse (art. 7º, IX) para segurança, prevenção a fraude e
  melhoria sem conteúdo; obrigação legal (art. 7º, II) para o ledger financeiro;
  consentimento (art. 7º, I) só para marketing.
- **Prós:** é o encaixe natural de um serviço contratado; não exige consentimento
  para o uso normal; permite manter o ledger.
- **Contras:** legítimo interesse exige teste de balanceamento e transparência
  (art. 10); conteúdo de conversa pode revelar dado sensível (art. 5º, II e
  art. 11) sem que a base "contrato" cubra o tratamento de sensível; **revisão
  jurídica obrigatória**.
- **Impacto #8:** registrar aceite dos termos e versão; nenhum consentimento
  para o uso normal.
- **Impacto #12:** política com finalidades e bases por operação.

#### Opção B: consentimento para tudo

- **Prós:** simples de explicar e revogável.
- **Contras:** o serviço deixa de funcionar sem consentimento; revogação
  obrigaria a parar o tratamento, inclusive o histórico; consentimento genérico
  é nulo (art. 8º, §4º); péssima experiência.
- **Impacto #8:** tela de consentimento, registro e revogação.
- **Impacto #12:** termos mais longos e frágeis.

#### Opção C: legítimo interesse para o conteúdo das conversas

- **Prós:** dispensa consentimento.
- **Contras:** é a base mais frágil para conteúdo íntimo; o titular pode se opor
  (art. 18, §2º); exige RIPD (art. 38) e teste documentado; risco alto.
- **Impacto #8:** nenhum.
- **Impacto #12:** exposição a questionamento da ANPD.

**Recomendação: A**, com aviso claro de que o usuário não deve colar dado
sensível e com o tratamento de sensível avaliado à parte. **Revisão jurídica.**

### Exportação

#### Opção A: autoatendimento em JSON/Markdown (recomendada)

- **Prós:** atende acesso e portabilidade (art. 18, II e V; art. 19) sem fila de
  suporte; o usuário baixa na hora; reduz custo.
- **Contras:** endpoint novo, autenticado, com limite de uso; export grande
  pode demorar; precisa de URL assinada ou streaming.
- **Impacto #8:** rota autenticada, rate limit, geração assíncrona e link
  temporário; log sem conteúdo.
- **Impacto #12:** "você pode exportar tudo em JSON".

#### Opção B: só sob solicitação, em até 15 dias

- **Prós:** nenhum código novo; atende o prazo do art. 19.
- **Contras:** trabalho manual; experiência ruim; risco de erro e de vazamento
  no envio.
- **Impacto #8:** procedimento de suporte e verificação de identidade.
- **Impacto #12:** canal e prazo na política.

#### Opção C: não oferecer

- **Prós:** nenhum.
- **Contras:** descumpre o direito de acesso/portabilidade.
- **Impacto #8:** nenhum.
- **Impacto #12:** risco regulatório.

**Recomendação: A**, com B como plano de contingência.

### Exclusão de conta

Vale o mesmo desenho do 4.1 (imediata, em cascata), com uma diferença: a conta
envolve login, carteira, ledger e assinatura.

- **Prós da exclusão imediata:** atende art. 18, VI; simples de entender.
- **Contras:** precisa preservar o ledger financeiro sem conteúdo (art. 16, I),
  cancelar assinatura no gateway (#10) e apagar o usuário do Auth.
- **Impacto #8:** exclusão em cascata, revogação de sessão, e-mail de
  confirmação, bloqueio de recadastro com o mesmo e-mail por um período (a
  decidir).
- **Impacto #12:** "apagamos sua conta e seu histórico; guardamos só os
  registros de cobrança exigidos por lei, sem o conteúdo".

**Recomendação:** exclusão imediata, ledger preservado sem conteúdo, e
cancelamento da assinatura antes de apagar o login. Se o gateway não permitir
cancelar sem e-mail, manter o e-mail apenas no ledger financeiro (mínimo
necessário) — **revisão jurídica**.

### Encarregado (DPO)

#### Opção A: encarregado interno, com canal publicado (recomendada no MVP)

- **Prós:** atende o art. 41; barato; uma pessoa (o dono) responde; contato
  visível na política e no app.
- **Contras:** exige disponibilidade e conhecimento; se o dono sair, fica sem
  encarregado.
- **Impacto #8:** página de contato e e-mail; nenhum sistema.
- **Impacto #12:** nome/contato do encarregado na política.

#### Opção B: encarregado externo (DPO as a service)

- **Prós:** profissional dedicado; cobre férias e saída do dono; custo previsível.
- **Contras:** custo mensal; precisa de contrato e de alguém que conheça o
  produto.
- **Impacto #8:** só o contato.
- **Impacto #12:** contrato e indicação.

#### Opção C: compartilhado/terceirizado com a flexibilização de pequeno porte

- **Prós:** a ANPD prevê tratamento diferenciado para agentes de pequeno porte,
  o que pode simplificar obrigações; reduz custo.
- **Contras:** a flexibilização não dispensa a indicação do encarregado nem a
  publicação do contato; é preciso confirmar o enquadramento; **revisão
  jurídica**.
- **Impacto #8:** contato publicado.
- **Impacto #12:** política e registro.

**Recomendação: A no MVP**, com contrato de B quando o volume justificar.

### Outros pontos que a decisão precisa cobrir

- **Transferência internacional (art. 33):** os provedores e a OpenRouter estão
  nos EUA; não há região no Brasil. Precisa de cláusulas contratuais/DPA e de
  transparência na política. **Revisão jurídica.**
- **Idade:** a política da OpenRouter exige 18+; o produto deve confirmar idade
  no cadastro (art. 14 trata de criança; adolescente exige cuidado). Impacto
  #8.
- **Registro das operações (art. 37) e RIPD (art. 38):** documento interno,
  não código; entra na #12.
- **Incidente (art. 48):** prazo e forma definidos pela ANPD; plano de resposta
  e contato. **Revisão jurídica.**
- **Logs:** o ADR já proíbe logar conteúdo; a retenção de log do Cloud Logging
  (padrão de 30 dias) não guarda mensagem; confirmar a configuração.

## Resumo do impacto nas issues #8 e #12

| Decisão | #8 (autenticação e conta) | #12 (termos e política) |
| --- | --- | --- |
| Retenção C (12 meses de inatividade + aviso) | job de expurgo, aviso por e-mail, exclusão em cascata | prazo e critério de inatividade |
| Exclusão A (imediata) | endpoint autenticado, cascata, Auth, PITR 7 dias | "exclusão imediata; backup expira em 7 dias" |
| Treino A (nunca) | sem toggle; acesso excepcional auditado | cláusula de não treino e ressalvas |
| Filtro B (ZDR + Safety Retention) | `provider.zdr`, `data_collection: deny`, exceção Google, log da política | subprocessadores, retenção por provedor, transferência |
| Base legal A | aceite e versão dos termos | finalidades e bases por operação |
| Exportação A | rota autenticada, rate limit, link temporário | "exporte tudo em JSON" |
| Encarregado A | contato publicado | nome/canal do encarregado |
| Idade 18+ | confirmação no cadastro | requisito de idade |

## Pendências e o que precisa de revisão jurídica

1. **Base legal do conteúdo** (contrato vs. legítimo interesse) e tratamento de
   dado sensível que o usuário cole na conversa.
2. **Retenção de segurança dos provedores** (30/90 dias) como base legítima e
   texto da política.
3. **Transferência internacional** para os EUA sem região no Brasil: DPA,
   cláusulas e informação ao titular.
4. **Encarregado** e enquadramento como agente de pequeno porte.
5. **Prazo e forma de comunicação de incidente** pela ANPD.
6. **Exclusão vs. ledger financeiro**: quanto do registro de cobrança pode
   ficar e por quanto tempo.
7. **Contrato/DPA com a OpenRouter** e lista de subprocessadores.
8. **Idade mínima** e como verificar sem coletar dado demais.

## Fontes

- OpenRouter, Zero Data Retention e camadas de política:
  <https://openrouter.ai/docs/guides/features/zdr.md>
- OpenRouter, roteamento e filtros de política:
  <https://openrouter.ai/docs/guides/routing/provider-selection.md>
- OpenRouter, privacidade: <https://openrouter.ai/privacy>
- OpenRouter, lista programática de endpoints ZDR:
  <https://openrouter.ai/api/v1/endpoints/zdr>
- OpenRouter, triagem de CSAM:
  <https://openrouter.ai/blog/announcements/csam-screening>
- AWS Bedrock, retenção de dados:
  <https://docs.aws.amazon.com/bedrock/latest/userguide/data-retention.html>
- Anthropic, retenção na API:
  <https://privacy.anthropic.com/en/articles/7996866-how-long-do-you-store-personal-data>
- OpenAI, privacidade empresarial: <https://openai.com/enterprise-privacy/>
- Google Cloud, governança de dados no Vertex:
  <https://cloud.google.com/vertex-ai/generative-ai/docs/data-governance>
- DeepInfra, privacidade: <https://deepinfra.com/privacy>
- Together, privacidade: <https://www.together.ai/privacy>
- Groq, privacidade: <https://groq.com/privacy-policy/>
- LGPD, Lei nº 13.709/2018:
  <https://www.planalto.gov.br/ccivil_03/_ato2015-2018/2018/lei/l13709.htm>
- ANPD: <https://www.gov.br/anpd/pt-br>

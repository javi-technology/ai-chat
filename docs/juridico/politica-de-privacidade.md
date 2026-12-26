# Política de privacidade do javi-chat

Versão v2, data 2026-12-26

Vinicius revisou e aprovou a v1 como proprietário do produto e decidiu
publicar a v2 com os pontos ainda não confirmados marcados como pendentes.
A análise profissional por advogado fica para melhoria posterior; essa aprovação
não constitui parecer de advogado nem certificação de adequação jurídica.
A publicação operacional não é declarada por este documento.
Veja [fontes e pendências](README.md).

**Mudanças da v2 (2026-12-26):** inclui a verificação automática de segurança
com classificador externo (§ 6), a linha correspondente na tabela da § 2 e as
linhas de retenção dessa verificação na tabela da § 4. Também registra, na
§ 2, que respostas parciais deixam de ser gravadas. A v1 é de 2026-12-08.

## 1. Responsável e contato

**Pendente:** identificação do controlador, dados de contato e endereço,
identificação/canal do encarregado e canal para solicitações de privacidade.
O bloco 4 escolheu encarregado interno no MVP, com canal publicado; a escolha
não preenche a identidade nem resolve seu enquadramento jurídico. Nenhum
contato ou entidade é presumido neste texto.

## 2. Dados, finalidades e compartilhamento

| Conjunto                                                                                                 | Finalidade prevista                                                                       | Processamento/destinatários previstos                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identidade, e-mail, verificação e telefone do Free                                                       | Autenticar, verificar acesso e prevenir abuso de múltiplas contas                         | Firebase Auth e validação na API; detalhes de SMS e premissas de compartilhamento em revisão na #37                                                                                                                               |
| Perfil, plano, versões e data de aceite                                                                  | Habilitar acesso e registrar aceite                                                       | API e Firestore do javi-chat                                                                                                                                                                                                        |
| Conversas, mensagens e respostas, inclusive histórico necessário ao contexto                             | Manter histórico e gerar respostas                                                        | Armazenamento do app; conteúdo enviado à OpenRouter e ao provedor que processa a resposta                                                                                                                                         |
| Contadores, identificadores e sinais de uso, IP convertido em HMAC e HMAC de e-mail nos fluxos de e-mail | Limitar requisições, detectar automação e prevenir abuso                                  | API, contadores no Firestore e logs de eventos sem conteúdo; IP não registrado em claro pelo módulo de abuso                                                                                                                      |
| Ledger de consumo, reservas e acertos                                                                    | Apurar consumo, auditar saldo e tratar disputas                                           | Módulo de billing e Firestore; sem texto de conversa, mas com identificadores, modelo, tokens, valores e datas                                                                                                                    |
| Mensagens e respostas marcadas pela verificação automática de segurança                                  | Verificar, antes da entrega, se o pedido ou a resposta violam a política de uso aceitável | Classificador `openai/gpt-oss-safeguard-20b`, acessado pela OpenRouter e executado no Amazon Bedrock, na região us-east-2 (EUA). A chamada só aceita um endpoint de retenção zero e não passa para outro provedor se esse falhar. |

Os registros de custo (ledger, reservas, verificação de segurança e imagem
grátis do dia) também guardam o plano da conta no momento do uso.

Para apurar o custo mensal, o javi-chat guarda, sem prazo e sem identificar a
conta, o total diário da verificação de segurança por plano e um registro por
imagem gerada (data, plano, modelo e custo).

O histórico pode ser reenviado como contexto em novas mensagens. Respostas
parciais não vazias (bloco 1) só aparecem no histórico anterior à verificação
automática de segurança (§ 6): desde ela, uma resposta interrompida é gravada
vazia. Não envie dados de terceiros sem autorização ou fundamento adequado e
evite inserir dados sensíveis sem necessidade. Esse cuidado não substitui a definição das bases legais do serviço.

**Para análise profissional posterior:** bases legais por operação, incluindo
conteúdo, dados sensíveis, telefone/SMS, segurança, ledger e aceite; papéis contratuais
dos destinatários; necessidade e minimização dos dados. As hipóteses discutidas
no bloco 4 não são apresentadas como conclusões jurídicas.

Há infraestrutura nos EUA: Firestore em `nam5` e Functions em `us-central1`,
conforme o ADR. A decisão de usar gateway e provedores também prevê
processamento internacional. **Pendente:** inventário efetivo de destinatários
e países, contratos/DPA e mecanismos de transferência internacional, a validar
por Vinicius, com análise profissional posterior. Não se presume adequação
jurídica dos contratos.

## 3. Não treino, processamento e segurança de terceiros

**Suas conversas não são usadas para treinar nem ajustar modelos.** Não há
leitura de conteúdo por padrão nem revisão de amostras para qualidade aprovada.
O acesso excepcional por obrigação legal ou segurança fica restrito, registrado
e auditado, conforme o bloco 4.

Esse compromisso convive com processamento para responder à mensagem e com
exceções de segurança. Segundo a decisão do bloco 4, a OpenRouter faz triagem
de material de abuso sexual infantil (CSAM), inclusive no tráfego ZDR, e pode
reter conteúdo sinalizado para revisão e obrigação legal. Os provedores podem
reter dados para segurança, sem treino. Não se promete que ninguém jamais
acesse conteúdo sinalizado, nem retenção zero.

A política de produto seleciona endpoints ZDR (sem armazenamento rotineiro),
com retenção de segurança permitida, sem treino: até 30 dias, com exceção de
prompts sinalizados pelo Google até 90 dias. Exclui endpoints que exijam
`aws_review` e modelos `:free`. Esses são os critérios registrados internamente,
não uma garantia contratual verificada por este documento; não fixam o prazo
da exceção de CSAM, que requer validação específica.

A lista inicial do bloco 4 inclui Azure, Amazon Bedrock, Google Vertex,
DeepInfra e Together; os demais candidatos dependem da conferência do DPA.
Não é uma lista de operadores efetivamente contratados. A decisão exige revisão
mensal das políticas e remoção de endpoints incompatíveis. A configuração
efetiva e a lista final precisam ser conferidas antes da publicação operacional.
A redação das ressalvas fica para análise profissional posterior.
O armazenamento do histórico no app é separado dessas políticas dos provedores.

## 4. Retenção e exclusão por conjunto de dados

| Camada                                                  | Decisão ou comportamento identificado                                                                                                                                                                                                                                   | Validações pendentes                                                                                                                                                                                                        |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Histórico no app                                        | Armazenamento das conversas no app; exclusão de conversa sem lixeira                                                                                                                                                                                                    | Validar redação final de retenção, sem prometer exclusão automática por inatividade                                                                                                                                         |
| Perfil, carteira, conversas e mensagens na exclusão     | Bloco 4 e código: exclusão em cascata dos dados do javi-chat; pode haver impedimento temporário ou falha parcial (§ 5)                                                                                                                                                    | Validar redação final e evidências de conclusão; não prometer eliminação simultânea de todas as camadas                                                                                                                     |
| Cópias de backup                                        | Bloco 4: expiração na janela do PITR, até 7 dias                                                                                                                                                                                                                        | Confirmar configuração efetiva, procedimento de recuperação e tratamento de exclusões em restauração                                                                                                                        |
| OpenRouter/provedores                                   | Processamento, ZDR e retenção de segurança conforme § 3                                                                                                                                                                                                                 | Conferir contratos, prazos efetivos e exceção CSAM; apagar no app não comprova apagamento imediato nesses sistemas                                                                                                          |
| Classificador de segurança (provedor)                   | Endpoint de retenção zero da OpenRouter, sem retenção para fins de segurança, executado no Amazon Bedrock (us-east-2), sem fallback. Exceções: triagem de CSAM e registros exigidos por lei, conforme a § 3.                                                            | **[PENDENTE]** Modo de retenção da AWS na conta da OpenRouter (confirmar com a OpenRouter). Cópia contra-assinada do DPA (opcional). Mecanismo de transferência internacional pela LGPD e base legal: análise profissional. |
| Sinais e contadores de abuso                            | Código: sinais com `expiresAt` de 30 dias; contadores de limite com expiração por janela e TTL                                                                                                                                                                          | Validar suficiência, efetividade e redação; TTL não promete remoção no instante exato da expiração                                                                                                                          |
| Registros de acesso                                     | Decisão de Vinicius: retenção de 6 meses, separada dos logs técnicos                                                                                                                                                                                                    | Confirmar configuração efetiva e validar redação jurídica                                                                                                                                                                   |
| Logs técnicos                                           | Decisão de Vinicius: retenção de 30 dias, sem conteúdo de conversa; conjunto distinto dos registros de acesso                                                                                                                                                           | Confirmar configuração efetiva e validar redação jurídica                                                                                                                                                                   |
| Registros de custo da verificação (sem conteúdo)        | Expiram 35 dias depois do fim do dia de uso, contado à meia-noite de Brasília. A exclusão é automática pelo Firestore, normalmente em até 24 horas após o vencimento.                                                                                                   | Nenhum.                                                                                                                                                                                                                     |
| Contador de recusas da verificação (sem conteúdo)       | Um registro por conta, que vence à meia-noite de Brasília do último dia em que houve verificação paga ou, se for mais tarde, 10 minutos depois da verificação paga mais recente. A exclusão é automática pelo Firestore, normalmente em até 24 horas após o vencimento. | Nenhum.                                                                                                                                                                                                                     |
| Registros técnicos (logs) da verificação (sem conteúdo) | Guardados por 30 dias no Google Cloud Logging e depois apagados.                                                                                                                                                                                                        | Nenhum. Se o prazo de logs do projeto mudar, este texto tem de mudar junto.                                                                                                                                                 |
| Ledger e evidências de disputas/segurança               | Ledger imutável preservado sem texto de conversa, ainda associado a identificadores                                                                                                                                                                                     | Definir base legal, campos necessários, prazo, acesso e destinação; não declarar anonimização nem retenção ilimitada de evidências                                                                                          |
| Identidade, telefone e sessões do Auth                  | Código atual preserva usuário do Auth e não revoga sessões ao excluir dados do javi-chat                                                                                                                                                                                  | Revisão aberta na #37 para Auth dedicado; não prometer preservação ou exclusão futura como decisão já aprovada                                                                                                              |

O compromisso de não treino não elimina a retenção descrita acima. Registros
de acesso por 6 meses e logs técnicos por 30 dias são conjuntos distintos,
conforme a decisão de Vinicius para estes textos. Não há prazo de ledger
ou evidências preenchido por suposição. A redação de retenção e das exceções
fica para análise profissional posterior.

## 5. Acesso, exclusão e atendimento

O canal para solicitações do titular e os procedimentos/prazos de
atendimento e comunicação de incidentes estão pendentes de definição e revisão.

A exclusão atual exige reautenticação recente (até 5 minutos). Enquanto houver
mensagem em andamento ou custo a acertar, pode ser recusada. Após falha parcial,
um marcador bloqueia recadastro e chat; repetição ou rotina agendada conclui o
que faltou. A decisão de exclusão sem lixeira não significa eliminação
instantânea diante desses impedimentos, backups ou retenções separadas.

O código preserva a identidade no Firebase Auth e não revoga sessões; o web
faz saída local. As referências antigas justificam isso por Auth compartilhado,
mas o destino passou a ser dedicado. A #37 revisa exclusão da identidade,
revogação, SMS e Identity Platform; este documento não antecipa seu resultado.
No recadastro atual há novo aceite e não retorna o histórico nem a recarga;
a franquia do mesmo período não é concedida novamente. Os lançamentos anteriores
ficam ocultos ao cliente pelo marco da nova conta, o que não equivale a apagá-los.

**Temas adicionais para análise profissional posterior:** idade mínima e
tratamento de dados de menores, critérios de confirmação de identidade, incidentes e alcance dos
direitos do titular. Identificação do controlador, bases legais, transferências
e retenção final continuam pendentes de definição ou validação; a aprovação
desta versão pelo proprietário não preenche essas lacunas nem equivale a
análise profissional.

## 6. Verificação automática de segurança

O javi-chat verifica as mensagens antes de gerar a resposta e confere a resposta
inteira antes de mostrá-la a você. A verificação tem duas partes.

1. **Verificação local, dentro do javi-chat.** Todas as mensagens passam por
   regras locais, que rodam na nossa própria infraestrutura e não enviam nada a
   terceiros. Essas regras indicam se a mensagem precisa de uma análise mais
   cuidadosa e conferem se a mensagem ou a resposta contêm dados internos do
   serviço.
2. **Classificador externo, só quando a verificação local marca a etapa.** Se
   a verificação local marcar o pedido ou a resposta como suspeitos, o
   conteúdo dessa etapa vai a um modelo de classificação de segurança de
   terceiros. O modelo responde apenas se o conteúdo é permitido ou não e, se
   não for, em qual categoria ele se encaixa. Quando nada é marcado, nenhum
   conteúdo vai ao classificador.

**O que é enviado ao classificador:**

- as instruções de classificação do javi-chat, um texto fixo e igual para todos;
- na verificação do pedido, as mensagens da conversa que iriam para o modelo
  que gera a resposta: a mensagem nova e o histórico usado como contexto, com
  as suas mensagens e as respostas anteriores;
- na verificação da resposta, o mesmo contexto mais a resposta gerada, antes
  de ela ser mostrada a você.

**O que não é enviado:** seu nome, e-mail, telefone, identificador de conta,
endereço IP, plano, saldo ou dados de pagamento. Também não vão os valores
internos de configuração e segurança do serviço, que são conferidos só na
verificação local. Se você escrever dados pessoais na própria mensagem, eles
seguem junto com o texto. Por isso, evite incluir dados sensíveis sem
necessidade (ver § 2).

**Por que:** para impedir pedidos e respostas proibidos pela
[política de uso aceitável](politica-de-uso-aceitavel.md) e para proteger
você, outras pessoas e o serviço. As categorias proibidas são dados internos
do serviço, conteúdo sexual, suicídio, ataques cibernéticos e obtenção de
senhas de terceiros. Quando o classificador recusa, a mensagem não é
respondida ou a resposta não é entregue.

**Onde e por quanto tempo:**

- A chamada passa pela OpenRouter e é executada no Amazon Bedrock, nos
  Estados Unidos.
- O javi-chat exige, em toda chamada, um endpoint que a OpenRouter classifica
  como de retenção zero: o conteúdo não fica guardado de forma rotineira depois
  do processamento. Exige também que esse endpoint não seja dos que a
  OpenRouter lista com retenção para fins de segurança. Se esse endpoint não
  estiver disponível, a chamada não é feita em outro lugar e a mensagem
  marcada não é respondida.
- A OpenRouter declara que não usa as entradas e saídas para treinar modelos.
  A AWS declara que o conteúdo enviado ao Amazon Bedrock não é usado para
  treinar modelos e não é compartilhado com os fornecedores dos modelos.
- **[PENDENTE: modo de retenção da AWS.]** O Bedrock permite que o titular da
  conta AWS (aqui, a OpenRouter) escolha se a AWS guarda dados para segurança.
  Não conseguimos confirmar de fora qual modo está ativo. Até a confirmação, o
  texto não afirma nada além da classificação de retenção zero feita pela
  OpenRouter.
- Há exceções, descritas na § 3:
  - a OpenRouter faz triagem automática de material de abuso sexual infantil
    (CSAM) nas entradas e pode guardar o conteúdo sinalizado para revisão e
    para cumprir obrigação legal;
  - registros exigidos por lei também ficam fora da retenção zero.
- Por isso o javi-chat não promete retenção zero absoluta.

**O que o javi-chat guarda da verificação:**

- **No banco de dados**, guarda registros de custo sem conteúdo: identificador
  da requisição, etapa (pedido ou resposta), dia, custo reservado e custo
  final. Guarda também, ligados à sua conta, um contador diário de gasto com a
  verificação e um contador de recusas.
- **Nos registros técnicos do serviço (logs)**, guarda a decisão, a
  categoria, os tipos de sinal da verificação local, o custo e o tempo.
- Nenhum desses registros guarda o texto, trechos, resumos ou hashes da
  mensagem ou da resposta.
- Os prazos estão na § 4.

**Custo:** a verificação não é cobrada de você. O javi-chat absorve o custo do
classificador e o das instruções de segurança enviadas ao modelo de resposta.

**Base legal:** **[PENDENTE: análise profissional.]** Ainda falta definir a
hipótese legal da LGPD para enviar o conteúdo ao classificador (por exemplo,
legítimo interesse em segurança e prevenção de abuso, ou execução de contrato)
e para a transferência internacional aos EUA. Essa análise é a mesma que a § 2
já indica.

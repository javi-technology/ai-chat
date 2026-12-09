# Política de privacidade do ai-chat

Versão v1, data 2026-12-08

Vinicius revisou e aprovou esta versão como proprietário do produto.
A análise profissional por advogado fica para melhoria posterior; essa aprovação
não constitui parecer de advogado nem certificação de adequação jurídica.
A publicação operacional não é declarada por este documento.
Veja [fontes e pendências](README.md).

## 1. Responsável e contato

**Pendente:** identificação do controlador, dados de contato e endereço,
identificação/canal do encarregado e canal para solicitações de privacidade.
O bloco 4 escolheu encarregado interno no MVP, com canal publicado; a escolha
não preenche a identidade nem resolve seu enquadramento jurídico. Nenhum
contato ou entidade é presumido neste texto.

## 2. Dados, finalidades e compartilhamento

| Conjunto                                                                                                 | Finalidade prevista                                               | Processamento/destinatários previstos                                                                          |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Identidade, e-mail, verificação e telefone do Free                                                       | Autenticar, verificar acesso e prevenir abuso de múltiplas contas | Firebase Auth e validação na API; detalhes de SMS e premissas de compartilhamento em revisão na #37            |
| Perfil, plano, versões e data de aceite                                                                  | Habilitar acesso e registrar aceite                               | API e Firestore do ai-chat                                                                                     |
| Conversas, mensagens e respostas, inclusive histórico necessário ao contexto                             | Manter histórico e gerar respostas                                | Armazenamento do app; conteúdo enviado à OpenRouter e ao provedor que processa a resposta                      |
| Contadores, identificadores e sinais de uso, IP convertido em HMAC e HMAC de e-mail nos fluxos de e-mail | Limitar requisições, detectar automação e prevenir abuso          | API, contadores no Firestore e logs de eventos sem conteúdo; IP não registrado em claro pelo módulo de abuso   |
| Ledger de consumo, reservas e acertos                                                                    | Apurar consumo, auditar saldo e tratar disputas                   | Módulo de billing e Firestore; sem texto de conversa, mas com identificadores, modelo, tokens, valores e datas |

O histórico pode ser reenviado como contexto em novas mensagens, incluindo
respostas parciais não vazias (bloco 1). Não envie dados de terceiros sem
autorização ou fundamento adequado e evite inserir dados sensíveis sem
necessidade. Esse cuidado não substitui a definição das bases legais do serviço.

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

**Bloqueio preventivo (issue #52; redação a revisar pelo proprietário):** a
API do ai-chat lê automaticamente a mensagem, o histórico reenviado e a
resposta só para decidir se recusa temas proibidos (§ 2 da
[política de uso aceitável](politica-de-uso-aceitavel.md)). Essa leitura é
local, sem envio a outro serviço nem pessoa. O pedido recusado na entrada não é
gravado nem enviado ao modelo. A resposta recusada na saída é verificada depois
da inferência: a mensagem do usuário já foi enviada ao modelo e gravada no
histórico, a resposta é descartada (gravada vazia) e o consumo já ocorrido no
provedor é cobrado. O registro da recusa leva só a categoria e o id técnico,
sem texto da conversa.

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

| Camada                                              | Decisão ou comportamento identificado                                                                                | Validações pendentes                                                                                                               |
| --------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| Histórico no app                                    | Armazenamento das conversas no app; exclusão de conversa sem lixeira                                                 | Validar redação final de retenção, sem prometer exclusão automática por inatividade                                                |
| Perfil, carteira, conversas e mensagens na exclusão | Bloco 4 e código: exclusão em cascata dos dados do ai-chat; pode haver impedimento temporário ou falha parcial (§ 5) | Validar redação final e evidências de conclusão; não prometer eliminação simultânea de todas as camadas                            |
| Cópias de backup                                    | Bloco 4: expiração na janela do PITR, até 7 dias                                                                     | Confirmar configuração efetiva, procedimento de recuperação e tratamento de exclusões em restauração                               |
| OpenRouter/provedores                               | Processamento, ZDR e retenção de segurança conforme § 3                                                              | Conferir contratos, prazos efetivos e exceção CSAM; apagar no app não comprova apagamento imediato nesses sistemas                 |
| Sinais e contadores de abuso                        | Código: sinais com `expiresAt` de 30 dias; contadores de limite com expiração por janela e TTL                       | Validar suficiência, efetividade e redação; TTL não promete remoção no instante exato da expiração                                 |
| Registros de acesso                                 | Decisão de Vinicius: retenção de 6 meses, separada dos logs técnicos                                                 | Confirmar configuração efetiva e validar redação jurídica                                                                          |
| Logs técnicos                                       | Decisão de Vinicius: retenção de 30 dias, sem conteúdo de conversa; conjunto distinto dos registros de acesso        | Confirmar configuração efetiva e validar redação jurídica                                                                          |
| Ledger e evidências de disputas/segurança           | Ledger imutável preservado sem texto de conversa, ainda associado a identificadores                                  | Definir base legal, campos necessários, prazo, acesso e destinação; não declarar anonimização nem retenção ilimitada de evidências |
| Identidade, telefone e sessões do Auth              | Código atual preserva usuário do Auth e não revoga sessões ao excluir dados do ai-chat                               | Revisão aberta na #37 para Auth dedicado; não prometer preservação ou exclusão futura como decisão já aprovada                     |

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

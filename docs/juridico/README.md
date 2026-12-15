# Rascunhos jurídicos do javi-chat — Refs #12

**RASCUNHO · NÃO PUBLICADO · PENDENTE DE REVISÃO JURÍDICA**

Versão de trabalho: `rascunho-2026-12-04-a`. Sem vigência ou versão publicada.

Este conjunto prepara a revisão dos [termos de uso](termos-de-uso.md), da
[política de privacidade](politica-de-privacidade.md) e da
[política de uso aceitável](politica-de-uso-aceitavel.md). Não constitui parecer,
aprovação jurídica, publicação ou conclusão da #12. A revisão jurídica cabe a
Vinicius/advogado indicado; o registro de quem revisou e quando será feito por
Vinicius. Nenhuma revisão de agente, inclusive da Forja, substitui essa etapa.

## Fontes e precedência

Base consultada: `origin/main` em `7b5688c`, em 03/12/2026. As decisões do
[bloco 4](../regras-de-negocio-chat-ia.md#4-dados-e-privacidade), do
[bloco 6](../regras-de-negocio-chat-ia.md#6-abuso-e-limites) e as questões do
[bloco 9](../regras-de-negocio-chat-ia.md#9-jurídico) orientam os textos.
As [opções do bloco 4](../opcoes-bloco-4-dados-privacidade.md) e as
[opções do bloco 6](../opcoes-bloco-6-abuso-e-limites.md) são análises e registros
históricos: recomendações não escolhidas não viram cláusulas.
O [ADR 0001](../adr/0001-stack-e-arquitetura.md), em especial sua atualização
para projeto próprio, complementa a arquitetura.

As issues [#10](https://github.com/javi-technology/ai-chat/issues/10),
[#12](https://github.com/javi-technology/ai-chat/issues/12) e
[#37](https://github.com/javi-technology/ai-chat/issues/37) estavam abertas na
consulta. A #10 continua dependência da publicação: seus critérios de aceite
não são decisões finais de cobrança. A #37 confirma o destino dedicado do Auth,
mas mantém a revisão das decisões de exclusão, SMS e Identity Platform pendente.
Não se presume comportamento futuro aprovado.

Para estes rascunhos, prevalece a decisão expressa de Vinicius, recebida pela
Torre nesta revisão: retirar exportação em JSON e expurgo por inatividade,
pois não estão implementados. Não são promessas nem requisitos de implementação
desta entrega. Registros de acesso por 6 meses e logs técnicos por 30 dias
são conjuntos distintos. As regras históricas fora de `docs/juridico/` não
foram alteradas; as demais pendências jurídicas permanecem.

| Origem                                                                          | Trechos nos rascunhos                             | Regra preservada                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bloco 4, histórico e exclusão, com a decisão expressa de Vinicius nesta revisão | Privacidade §§ 4–5; termos § 5                    | Armazenamento do histórico, exclusão sem lixeira, ledger separado e PITR até 7 dias como decisão de produto; sem promessa de expurgo por inatividade                                                                                                                                                              |
| Bloco 4, treino e provedores                                                    | Privacidade §§ 2–3; termos § 3; uso aceitável § 3 | Não treino; ZDR com retenção de segurança permitida; ressalva CSAM                                                                                                                                                                                                                                                |
| Bloco 6, limites e automação                                                    | Termos § 2; uso aceitável §§ 1–3                  | Conta pessoal, interface, proibição de scripts e revenda; sinais sem conteúdo                                                                                                                                                                                                                                     |
| Bloco 6, moderação, e #57 (v2)                                                  | Uso aceitável §§ 2–3; privacidade §§ 2, 4 e 6     | OpenRouter/provedores; verificação local em toda mensagem e classificador externo só nas etapas marcadas ([privacidade § 6](politica-de-privacidade.md#6-verificação-automática-de-segurança)), com os [PENDENTE] de retenção da AWS, DPA, base legal e transferência mantidos; ações por categoria ainda abertas |
| Bloco 9 e DOD da #12                                                            | Termos §§ 1 e 6; uso aceitável § 1                | Aviso de erro da IA e responsabilidade pelo uso; revisão e aceite ainda necessários                                                                                                                                                                                                                               |

## Checklist antes de publicar

As pendências abaixo não reabrem as regras já decididas. Distinguem validação
jurídica, decisão de produto ainda aberta e comprovação de implementação.

| Pendência                                                                                                    | Trecho afetado e evidência                                                                                                                                                                                                                       | Responsável pela decisão/validação                                                       |
| ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| [ ] Identificar controlador, endereço, contato e canal de privacidade; confirmar encarregado e enquadramento | Privacidade § 1; termos § 6. Encarregado interno é a escolha do bloco 4; identidade, canal e enquadramento não estão preenchidos                                                                                                                 | Vinicius, com advogado indicado                                                          |
| [ ] Validar bases legais por finalidade, dados sensíveis, idade mínima e atendimento a titulares/incidentes  | Privacidade §§ 2 e 5; termos §§ 2 e 6. Hipóteses da análise do bloco 4 não equivalem a parecer                                                                                                                                                   | Vinicius/advogado indicado                                                               |
| [ ] Validar contratos/DPA, lista efetiva de operadores, países e mecanismo de transferência                  | Privacidade §§ 2–3. Lista inicial e candidatos do bloco 4 não comprovam contratação; confirmar políticas vigentes antes da publicação                                                                                                            | Vinicius/advogado indicado, com evidências técnicas da implementação                     |
| [ ] Validar redação de retenção por conjunto de dados e eventual preservação de evidências                   | Privacidade § 4. Registros de acesso por 6 meses e logs técnicos por 30 dias são conjuntos distintos, conforme decisão de Vinicius; confirmar configuração efetiva e validar redação jurídica sem tratar os prazos como conflito                 | Vinicius/advogado indicado, com evidências técnicas da implementação                     |
| [ ] Resolver premissas antigas de Auth compartilhado                                                         | Privacidade § 5; termos § 5; #37. `account/deletion.ts` preserva identidade e sessões; a justificativa compartilhada nos blocos 4/6 e no comentário do código está desatualizada frente ao destino dedicado. Não foi alterada por estes textos   | Vinicius na #37, com advogado e implementação posterior se aprovada                      |
| [ ] Confirmar configuração de backup/PITR                                                                    | Privacidade § 4; termos § 5. A configuração efetiva de PITR não foi consultada; confirmar a janela de até 7 dias prevista no bloco 4 e o procedimento de recuperação                                                                             | Vinicius, com evidências técnicas da implementação                                       |
| [ ] Comprovar política efetiva de roteamento e revisão mensal                                                | Privacidade § 3. `openrouter/chat.ts` envia `zdr` e `data_collection: 'deny'`; `catalog/catalog.ts` ainda usa documentos operacionais sem política por endpoint. Não comprova sozinho Safety Retention, exclusão de `aws_review` ou contratos    | Vinicius, com evidências técnicas da implementação e revisão jurídica dos contratos      |
| [ ] Definir procedimento de contestação e ações de moderação por categoria                                   | Uso aceitável §§ 2–3. Bloco 6 escolhe aplicação gradual, mas deixa ações por categoria abertas; `abuse/abuse-signals.ts` registra sinais e não suspende                                                                                          | Vinicius, com advogado indicado                                                          |
| [ ] Concluir regras comerciais sem inventar cláusulas                                                        | Termos § 4; bloco 5 e #10 abertos: cobrança, carência, cancelamento, reembolso e requisitos fiscais                                                                                                                                              | Vinicius na #10, com advogado indicado                                                   |
| [ ] Validar consumidores, responsabilidade, direitos sobre conteúdo e foro                                   | Termos §§ 1 e 6. Sem renúncia genérica, cessão de direitos ou foro inventado                                                                                                                                                                     | Vinicius/advogado indicado                                                               |
| [ ] Registrar revisão jurídica, publicar e vincular aceite às versões finais                                 | Todos os documentos; #12. `account/profile.ts` registra versões de termos/privacidade e data, mas não há versão independente de uso aceitável em `account/legal.ts`; definir sua vinculação e reaceite sem tratar o rascunho como versão vigente | Vinicius registra revisão; responsáveis pela publicação/implementação a designar por ele |

O ledger preservado não contém texto de conversa, mas `billing/ledger.ts`
mantém `uid`, `requestId`, modelo, tokens, valores e data. Portanto, não se
deve repetir a afirmação histórica de que o ledger é necessariamente “sem dado
pessoal”: ausência de conteúdo não prova anonimização. Base legal, necessidade,
campos e prazo de retenção precisam de validação jurídica.

Não houve pesquisa jurídica externa nem confirmação de contratos ou de
configuração em produção. Os prazos de provedores citados nos rascunhos são
os da decisão interna, sujeitos à conferência contratual antes de publicar.
Este trabalho não altera regras, produto, `config/legal` ou dados e não autoriza
deploy, merge ou encerramento da #12.

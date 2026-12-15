# Termos de uso do javi-chat

Versão v1, data 2026-12-08

Vinicius revisou e aprovou esta versão como proprietário do produto.
A análise profissional por advogado fica para melhoria posterior; essa aprovação
não constitui parecer de advogado nem certificação de adequação jurídica.
A publicação operacional não é declarada por este documento.
Consulte as [pendências e fontes](README.md).

## 1. Serviço e respostas de IA

O javi-chat permite conversar com modelos de inteligência artificial, processados
por meio da OpenRouter e de provedores de modelos. **Respostas de IA podem
errar**, conter informações incompletas, desatualizadas ou inventadas. Verifique
o conteúdo antes de utilizá-lo e busque avaliação profissional quando a decisão
exigir conhecimento especializado.

Você é responsável pelo conteúdo que envia, por verificar o conteúdo gerado e
pelo uso que faz dele, inclusive ao compartilhá-lo ou tomar decisões com base
nas respostas. Essa responsabilidade não constitui aprovação automática de
qualquer conteúdo nem dispensa a análise profissional posterior das
responsabilidades do serviço e dos direitos do consumidor.

Origem: bloco 9 e DOD da #12. **Para análise profissional posterior:** redação
de responsabilidade, limites aplicáveis e direitos sobre entradas e saídas;
não se declara cessão, exclusividade ou garantia de titularidade.

## 2. Conta e uso permitido

A conta é pessoal e intransferível. Use o serviço somente pela interface do
javi-chat. É proibido compartilhar senha, revender acesso, disponibilizar sua
conta a terceiros, executar scripts, bots ou extração automatizada, inclusive
automação para uso pessoal. Não há API pública prevista no MVP.

O acesso ao chat exige autenticação, e-mail verificado e perfil com aceite.
O plano Free exige telefone verificado por SMS, conforme o bloco 6. Não use
múltiplas contas para contornar franquias ou medidas contra abuso. Os limites
por plano, por IP e de requisições simultâneas podem impedir temporariamente
novos envios; os valores são configuráveis. A
[política de uso aceitável](politica-de-uso-aceitavel.md) detalha essas regras.

Origem: bloco 6. **Pendências:** idade mínima e representação de menores
aguardam definição, com análise profissional posterior; a revisão de SMS,
Identity Platform e premissas de Auth dedicado está na #37. Não se presume
sua conclusão.

## 3. Conversas e privacidade

**Suas conversas não são usadas para treinar nem ajustar modelos.** Ninguém
lê o conteúdo por padrão; acesso excepcional por obrigação legal ou segurança
deve ser registrado e auditado. Esse compromisso inclui as ressalvas da
[política de privacidade](politica-de-privacidade.md): triagem de material de
abuso sexual infantil (CSAM) pela OpenRouter e retenção de segurança pelos
provedores, sem treino. Não significa retenção zero, ausência de processamento
por terceiros ou impossibilidade de revisão de conteúdo sinalizado.

Origem: bloco 4. A aderência do roteamento e dos contratos precisa ser
comprovada antes da publicação operacional, conforme o checklist.

## 4. Consumo e condições comerciais

O consumo é medido em pontos internos vinculados ao custo real de inferência.
Há reserva antes do envio e acerto posterior; interromper uma resposta pode
continuar gerando custo no provedor. A franquia não acumula entre períodos;
a recarga não expira e é consumida depois da franquia. Essas regras de produto
já constam dos blocos 1 e 2 e não definem, por si, as condições comerciais finais.

**Pendente na #10, com análise profissional posterior:** gateway, meios de
pagamento, assinaturas e recargas operacionais, falha de pagamento, carência,
cancelamento, reembolso e informações fiscais. Esta versão não fixa prazo,
direito contratual, penalidade ou política de reembolso; não autoriza cobrança.
O efeito financeiro da exclusão da conta, inclusive o zeramento de recarga
previsto no bloco 4 e no código, deve ser confrontado com essas regras antes
da publicação operacional. Excluir dados não deve ser apresentado como fluxo
de cancelamento de assinatura já implementado.

## 5. Histórico e exclusão

O app armazena o histórico e permite apagar conversas e excluir os dados da
conta sem lixeira, preservando separadamente o ledger
sem texto de conversa e a janela de backup de até 7 dias. As condições,
limitações atuais e comprovações pendentes estão na política de privacidade.

A exclusão atual exige login recente e pode ser recusada enquanto houver envio
em andamento ou custo pendente. Falhas parciais exigem conclusão e bloqueiam
recadastro/chat enquanto pendentes. Não se promete eliminação instantânea de
todos os registros. A identidade do Firebase Auth e suas sessões são preservadas
pelo código atual; sua revisão para Auth dedicado está aberta na #37.

## 6. Identificação, atendimento e versão

**Pendências explícitas:** identificação e endereço do
responsável pelo serviço; canal de atendimento e privacidade; tratamento de
consumidores; foro e resolução de controvérsias; idade mínima; regras de
alteração dos documentos e comunicação/reaceite das novas versões. Não há
foro, contato ou identidade jurídica preenchidos por suposição.

O cadastro atual registra versões de termos e privacidade e data de aceite.
A publicação operacional, a vinculação da política de uso aceitável e o aceite
versionado continuam pendentes na #12. A aprovação desta versão por Vinicius
não declara essas etapas concluídas; a análise profissional fica para melhoria
posterior.

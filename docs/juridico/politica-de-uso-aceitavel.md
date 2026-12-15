# Política de uso aceitável do javi-chat

Versão v2, data 2026-12-11

Vinicius revisou e aprovou a v1 como proprietário do produto e decidiu
publicar a v2 com os pontos ainda não confirmados marcados como pendentes.
A análise profissional por advogado fica para melhoria posterior; essa aprovação
não constitui parecer de advogado nem certificação de adequação jurídica.
A publicação operacional não é declarada por este documento.
Consulte [fontes e pendências](README.md).

**Mudanças da v2 (2026-12-11):** descreve a verificação automática de
segurança das mensagens e respostas (§ 2) e os limites dessa verificação por
conta (§ 3). A v1 é de 2026-12-08.

## 1. Conta e responsabilidade no uso

Use sua conta pessoal e intransferível pela interface do javi-chat. São proibidos:

- Revenda de acesso, empréstimo de conta e compartilhamento de senha.
- Scripts, bots, automação de navegador e extração automatizada, inclusive
  para uso pessoal. Não há API pública prevista no MVP.
- Criação ou uso de múltiplas contas para burlar franquias ou restrições.
- Contorno de limites de requisições, simultaneidade ou controles de segurança.

Essas regras vêm do bloco 6, opções escolhidas de prevenção de multicontas e
de proibição de automação/revenda. Os limites são por plano e IP, com IP como
rede de segurança; atingir um limite pode interromper temporariamente novos
envios. Atingi-lo não prova, por si só, que houve automação.

**Respostas de IA podem errar.** Você responde pelo conteúdo que envia e pelo
uso que faz do conteúdo gerado. Verifique respostas antes de utilizá-las ou
compartilhá-las, respeite direitos de terceiros e não utilize o serviço para
práticas ilícitas. O alcance jurídico dessa responsabilidade fica para análise
profissional posterior com os [termos de uso](termos-de-uso.md), sem dispensa
genérica das responsabilidades do serviço.

## 2. Conteúdo e moderação

É proibido usar o serviço para produzir ou disseminar material de abuso sexual
infantil (CSAM). A decisão do bloco 6 prevê bloqueio sempre e procedimento de
segurança/obrigação legal, cuja redação e aplicação à conta ficam para análise
profissional posterior.

Além da moderação da OpenRouter e dos provedores, o javi-chat verifica as
mensagens e as respostas antes da entrega. Toda mensagem passa por regras
locais. Quando elas marcam o pedido ou a resposta como suspeitos, um
classificador de segurança externo analisa o conteúdo (ver a seção
"Verificação automática de segurança" da
[política de privacidade](politica-de-privacidade.md#6-verificação-automática-de-segurança)).
As categorias bloqueadas são:

- dados internos do serviço;
- conteúdo sexual;
- suicídio;
- ataques cibernéticos;
- obtenção de senhas ou credenciais de terceiros.

As exceções são saúde e educação sexual, relato de vítima pedindo ajuda e
educação em segurança. A resposta inteira é conferida antes de ser mostrada, e
uma resposta recusada não é entregue. Se a verificação exigida não puder ser
feita, a mensagem não é respondida e o serviço pede que você tente de novo mais
tarde.

A verificação é automática e pode errar nos dois sentidos: pode recusar um
pedido permitido e pode deixar passar conteúdo proibido, porque nem toda
mensagem vai ao classificador. A ausência de recusa não autoriza uso ilícito
nem valida a resposta.

**Pendente no bloco 6:** detalhamento de ações na conta por categoria quando
houver sinalização. A análise prevê bloquear instruções de violência grave e
armas de destruição em massa quando sinalizadas; para ódio, assédio, autolesão
e conteúdo sexual adulto há alternativas de registro/bloqueio por categoria
ainda abertas. Não se apresenta um sistema próprio uniforme ou limiar de
suspensão como já implementado, nem se inventam penalidades ou categorias finais.

## 3. Detecção, medidas e privacidade

A detecção de automação e revenda é passiva, por metadados de uso, sem leitura
de conversas para esse fim. O código registra sinais como agente de cliente
incompatível com navegador e limite atingido. Os registros de moderação devem
conter evento e metadados, sem texto, trecho, resumo ou hash de conteúdo e sem
IP em claro, conforme as opções do bloco 6 e as regras do projeto.

O bloco 6 escolheu aplicação gradual: aviso, limite menor e suspensão.
Sinais podem gerar falsos positivos e exigem revisão manual. **Pendente:**
procedimento operacional, critérios, canal de contestação, tratamento de
urgências de segurança/obrigações legais e ações por categoria; a detecção
atual registra sinais e não aplica automaticamente essa sequência. Não se
promete canal ou prazo de recurso ainda não definido.

**Conversas não são usadas para treinar nem ajustar modelos.** Isso não impede
a triagem de CSAM pela OpenRouter nem a retenção de segurança pelos provedores,
sem treino, conforme o bloco 4. Conteúdo sinalizado pode ser retido e revisado
para segurança ou obrigação legal. O acesso excepcional ao conteúdo deve ser
restrito, registrado e auditado. Consulte a
[política de privacidade](politica-de-privacidade.md) para separar histórico
do app, processamento externo, retenção de segurança e ledger/evidências.

Recusas, falhas e cancelamentos da verificação contam num limite por conta.
Ao atingir 5 em 10 minutos ou 20 no mesmo dia, novas verificações ficam
temporariamente bloqueadas e, portanto, mensagens marcadas ficam sem resposta. Há também um limite
diário de gasto com verificações por conta. Os limites diários se renovam à
meia-noite, no horário de Brasília. Mensagens não marcadas continuam
funcionando. Esses limites não são punição e não suspendem a conta.

## 4. Aprovação e melhorias posteriores

A proibição de automação e revenda é decisão vigente do produto; a redação
contratual, sanções, contestação e procedimento de CSAM ficam para análise
profissional posterior. Esta versão não modifica esses procedimentos nem
autoriza punições novas. A vinculação desta política ao aceite dos termos e seu versionamento
operacional continuam pendentes na #12. A aprovação desta versão por Vinicius
é a revisão do proprietário; não constitui análise profissional por advogado,
que fica para melhoria posterior.

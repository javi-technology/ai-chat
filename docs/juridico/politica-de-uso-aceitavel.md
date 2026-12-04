# Política de uso aceitável do ai-chat

**RASCUNHO · NÃO PUBLICADO · PENDENTE DE REVISÃO JURÍDICA**

Versão de trabalho: `rascunho-2026-12-03-a`. Sem vigência ou versão publicada.
Revisão jurídica ainda não registrada, a cargo de Vinicius/advogado indicado,
com registro por Vinicius. Consulte [fontes e pendências](README.md).

## 1. Conta e responsabilidade no uso

Use sua conta pessoal e intransferível pela interface do ai-chat. São proibidos:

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
práticas ilícitas. O alcance jurídico dessa responsabilidade será revisado
com os [termos de uso](termos-de-uso.md), sem dispensa genérica das
responsabilidades do serviço.

## 2. Conteúdo e moderação

É proibido usar o serviço para produzir ou disseminar material de abuso sexual
infantil (CSAM). A decisão do bloco 6 prevê bloqueio sempre e procedimento de
segurança/obrigação legal, cuja redação e aplicação à conta exigem revisão jurídica.

A moderação escolhida é a da OpenRouter e dos provedores, sem classificador
próprio de conteúdo aprovado. Ela pode recusar solicitações; a cobertura varia
entre modelos, e não há garantia de detecção de todo conteúdo prejudicial.
Ausência de bloqueio não autoriza uso ilícito nem valida a resposta.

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

## 4. Condições para publicação

A proibição de automação e revenda é decisão vigente do produto; a redação
contratual final, sanções, contestação e procedimento de CSAM precisam de revisão
jurídica. Este rascunho não modifica esses procedimentos nem autoriza punições
novas. A vinculação desta política ao aceite dos termos e seu versionamento
final continuam pendentes na #12. A aprovação jurídica será registrada por
Vinicius, nunca presumida a partir deste documento ou de revisão técnica.

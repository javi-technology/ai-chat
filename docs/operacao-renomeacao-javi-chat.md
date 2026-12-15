# Operação: troca de ai-chat para javi-chat (#96)

Passos manuais no Console Firebase e no Google Cloud, projeto `aichat-a7bbe`. O
código e a pipeline já apontam para o site `javi-chat`; nada desta lista é feito
pelo repositório.

## Antes de aprovar o primeiro deploy

Sem os domínios autorizados, a confirmação do celular e a reautenticação pelo
Google falham no site novo.

- [ ] **Domínios autorizados** (Firebase Auth → Settings → Authorized domains):
      incluir `javi-chat.web.app` e `javi-chat.firebaseapp.com`. Manter
      `ai-chat-javi.web.app`, `ai-chat-javi.firebaseapp.com` e
      `aichat-a7bbe.firebaseapp.com` (este é o `authDomain` do app e nunca sai).
- [ ] **Chave web do Firebase** (Google Cloud → APIs e serviços → Credenciais):
      se a chave tiver restrição por referenciador HTTP, incluir os dois
      domínios novos.
- [ ] **Login Google** (Google Cloud → Google Auth Platform → Branding): nome do
      app `javi-chat`; conferir logotipo, e-mail de suporte e página inicial
      (`https://javi-chat.web.app`). Mudar nome ou logotipo pode exigir nova
      verificação do Google.
- [ ] **Nome público do projeto** (Firebase → Configurações do projeto → Geral →
      Nome público): `javi-chat`. É o valor de `%APP_NAME%` nos modelos.
- [ ] **Modelos do Firebase Auth** (Authentication → Templates): conferir que
      verificação de e-mail, redefinição de senha, mudança de e-mail e SMS
      mostram `javi-chat` no assunto, no corpo e no nome do remetente.

## Primeiro deploy no site javi-chat

- [ ] Aprovar o job `Deploy to Firebase` no environment `production` depois do
      merge. Ele publica as Functions (com as origens novas) antes do Hosting.
- [ ] Abrir `https://javi-chat.web.app`: título `javi-chat`, login, confirmação
      do celular por SMS e envio de uma mensagem.
- [ ] Pedir uma redefinição de senha e conferir o nome no e-mail recebido.
- [ ] Abrir `https://ai-chat-javi.web.app` e enviar uma mensagem: o site antigo
      continua funcionando na transição.

A sessão fica guardada por domínio: quem abrir o site novo precisa entrar de
novo. Conta, conversas e saldo são os mesmos.

## Em aberto: site antigo `ai-chat-javi`

- [ ] **Decisão pendente do Vinicius:** redirecionar para
      `https://javi-chat.web.app` ou desativar. Até lá o site fica no ar com a
      última versão publicada, ainda com o nome `ai-chat`, e não recebe novos
      deploys.

## Depois da transição

Só quando o site antigo não servir mais o app:

- [ ] Esvaziar `LEGACY_HOSTING_ORIGINS` em `functions/src/index.ts` e o
      `LEGACY_HOSTING_HOSTS` do teste, por issue e PR.
- [ ] Remover `ai-chat-javi.web.app` e `ai-chat-javi.firebaseapp.com` dos
      domínios autorizados do Firebase Auth e da restrição da chave web, se
      houver.

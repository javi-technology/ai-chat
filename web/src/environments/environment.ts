import type { AppEnvironment } from '../app/core/environment';

/**
 * Produção. A configuração do Firebase é pública (não é segredo), mas o app
 * web do ai-chat ainda não foi registrado no projeto `aichat-a7bbe`:
 * `apiKey` e `appId` entram quando o registro for feito.
 */
export const environment: AppEnvironment = {
  apiBaseUrl: 'https://southamerica-east1-aichat-a7bbe.cloudfunctions.net/chatApi',
  firebase: {
    apiKey: '',
    appId: '',
    authDomain: 'aichat-a7bbe.firebaseapp.com',
    projectId: 'aichat-a7bbe',
  },
  useEmulators: false,
};

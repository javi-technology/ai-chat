import type { AppEnvironment } from '../app/core/environment';

/**
 * Produção. A configuração do Firebase é pública (não é segredo), mas o app
 * web do ai-chat ainda não foi registrado no projeto `javitech-8797d`:
 * `apiKey` e `appId` entram quando o registro for feito.
 */
export const environment: AppEnvironment = {
  apiBaseUrl: 'https://southamerica-east1-javitech-8797d.cloudfunctions.net/chatApi',
  firebase: {
    apiKey: '',
    appId: '',
    authDomain: 'javitech-8797d.firebaseapp.com',
    projectId: 'javitech-8797d',
  },
  useEmulators: false,
};

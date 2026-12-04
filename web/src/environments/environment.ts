import type { AppEnvironment } from '../app/core/environment';

/** Produção: app web registrado no projeto `aichat-a7bbe` (configuração pública, não é segredo). */
export const environment: AppEnvironment = {
  apiBaseUrl: 'https://southamerica-east1-aichat-a7bbe.cloudfunctions.net/chatApi',
  firebase: {
    apiKey: 'AIzaSyCeF78-iXJxH_cB9v2euEcvKWTvo8DAXmw',
    appId: '1:497458817102:web:9e3c91b0e8719316937b1f',
    authDomain: 'aichat-a7bbe.firebaseapp.com',
    projectId: 'aichat-a7bbe',
  },
  useEmulators: false,
};

import type { AppEnvironment } from '../app/core/environment';

/**
 * App web do ai-chat no projeto `aichat-a7bbe`. A configuração do Firebase é
 * pública (não é segredo). Fica fora do `environment.ts` para o teste poder
 * importá-la: o build de teste troca o `environment.ts` pelo de desenvolvimento.
 */
export const productionFirebase: AppEnvironment['firebase'] = {
  apiKey: 'AIzaSyCeF78-iXJxH_cB9v2euEcvKWTvo8DAXmw',
  appId: '1:497458817102:web:9e3c91b0e8719316937b1f',
  authDomain: 'aichat-a7bbe.firebaseapp.com',
  projectId: 'aichat-a7bbe',
};

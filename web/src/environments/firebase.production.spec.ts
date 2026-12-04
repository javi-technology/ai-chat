import { productionFirebase } from './firebase.production';

// O build de teste usa a configuração `development`, que troca
// `environment.ts` por `environment.development.ts` (fileReplacements).
// Por isso o teste importa a configuração de produção direto do módulo dela.
describe('Firebase de produção', () => {
  it('aponta para o projeto aichat-a7bbe', () => {
    expect(productionFirebase.projectId).toBe('aichat-a7bbe');
    expect(productionFirebase.authDomain).toBe('aichat-a7bbe.firebaseapp.com');
  });

  it('tem apiKey e appId do app web preenchidos', () => {
    expect(productionFirebase.apiKey).toBe('AIzaSyCeF78-iXJxH_cB9v2euEcvKWTvo8DAXmw');
    expect(productionFirebase.appId).toBe('1:497458817102:web:9e3c91b0e8719316937b1f');
  });
});

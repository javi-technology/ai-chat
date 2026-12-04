/// <reference types="node" />
import { readFileSync } from 'node:fs';

// O build de teste usa a configuração `development`, cujo `fileReplacements`
// troca este arquivo pelo `environment.development.ts` em qualquer import.
// Por isso o teste lê o texto do `environment.ts` de produção no disco.
const production = readFileSync('src/environments/environment.ts', 'utf8');

describe('environment de produção', () => {
  it('aponta para a chatApi em us-central1 no projeto aichat-a7bbe sem emulador', () => {
    expect(production).toContain(
      "apiBaseUrl: 'https://us-central1-aichat-a7bbe.cloudfunctions.net/chatApi'",
    );
    expect(production).toContain("projectId: 'aichat-a7bbe'");
    expect(production).toContain('useEmulators: false');
  });

  it('tem apiKey e appId do app web preenchidos', () => {
    expect(production).toContain("apiKey: 'AIzaSyCeF78-iXJxH_cB9v2euEcvKWTvo8DAXmw'");
    expect(production).toContain("appId: '1:497458817102:web:9e3c91b0e8719316937b1f'");
  });
});

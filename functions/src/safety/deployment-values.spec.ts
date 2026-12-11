import { deploymentProtectedValues } from './deployment-values';

describe('deploymentProtectedValues', () => {
  it('junta as chaves, o segredo do HMAC, o id do projeto e os hosts do Hosting', () => {
    expect(
      deploymentProtectedValues({
        openrouterApiKey: 'sk-or-v1-ficticia',
        safetyApiKey: 'sk-or-v1-ficticia-seguranca',
        ipHashSecret: 'segredo-hmac-ficticio',
        projectId: 'projeto-ficticio-42',
        hosts: ['site-ficticio.web.app'],
      }),
    ).toEqual([
      'sk-or-v1-ficticia',
      'sk-or-v1-ficticia-seguranca',
      'segredo-hmac-ficticio',
      'projeto-ficticio-42',
      'site-ficticio.web.app',
    ]);
  });

  it('ignora valor ausente em vez de comparar com texto vazio', () => {
    expect(
      deploymentProtectedValues({
        openrouterApiKey: '',
        safetyApiKey: 'sk-or-v1-ficticia-seguranca',
        ipHashSecret: '',
        projectId: '',
        hosts: [],
      }),
    ).toEqual(['sk-or-v1-ficticia-seguranca']);
  });
});

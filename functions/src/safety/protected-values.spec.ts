import { deploymentProtectedValues } from './protected-values';

describe('deploymentProtectedValues', () => {
  it('junta segredos, id do projeto e hosts das origens, sem vazios nem repetidos', () => {
    expect(
      deploymentProtectedValues({
        secrets: ['sk-or-v1-ficticia', '', '  segredo-ficticio  '],
        projectId: 'projeto-ficticio',
        origins: ['https://site-ficticio.web.app', 'https://site-ficticio.web.app'],
      }),
    ).toEqual([
      'sk-or-v1-ficticia',
      'segredo-ficticio',
      'projeto-ficticio',
      'site-ficticio.web.app',
    ]);
  });

  it('um segredo ilegível não derruba os demais valores', () => {
    expect(
      deploymentProtectedValues({
        secrets: [undefined],
        projectId: 'projeto-ficticio',
        origins: [],
      }),
    ).toEqual(['projeto-ficticio']);
  });
});

import { TestBed } from '@angular/core/testing';
import { APP_VERSION, buildVersion, versionLabel } from './app-version';

describe('versão do app', () => {
  it('mostra a versão do CI com o prefixo v', () => {
    expect(versionLabel('1.2.3')).toBe('v1.2.3');
  });

  it('fora do CI mostra dev, sem inventar número', () => {
    expect(versionLabel('dev')).toBe('dev');
    expect(versionLabel('')).toBe('dev');
    expect(versionLabel('1.2')).toBe('dev');
  });

  it('sem a versão definida no build, o token vale dev', () => {
    expect(buildVersion()).toBe('dev');
    expect(TestBed.inject(APP_VERSION)).toBe('dev');
  });
});

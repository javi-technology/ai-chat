import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { ProfileSetup, type ProfileState } from '../../core/auth/profile-setup';
import { buttonByText, query } from '../../../testing/dom';
import { FakeAuthGateway, settle } from '../../../testing/fake-auth-gateway';
import { HomePage } from './home-page';

@Component({ selector: 'app-chat', template: '<p>chat</p>' })
class ChatStub {}

async function render(ensure: () => Promise<ProfileState>) {
  const profile = { ensure: vi.fn(ensure) };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: AuthGateway, useValue: new FakeAuthGateway() },
      { provide: ProfileSetup, useValue: profile },
    ],
  });
  // O chat tem testes próprios; aqui basta saber que ele aparece.
  TestBed.overrideComponent(HomePage, { set: { imports: [ChatStub] } });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(HomePage);
  await settle(fixture);
  return { profile, navigate, fixture, root: fixture.nativeElement as HTMLElement };
}

describe('HomePage', () => {
  it('mostra o chat quando a conta está pronta', async () => {
    const { profile, root } = await render(() => Promise.resolve('ready'));

    expect(profile.ensure).toHaveBeenCalledWith(expect.objectContaining({ uid: 'ana' }));
    expect(query(root, 'app-chat').textContent).toContain('chat');
  });

  it('leva para o aceite dos termos quando falta o perfil', async () => {
    const { navigate } = await render(() => Promise.resolve('needs-terms'));

    expect(navigate).toHaveBeenCalledWith('/complete-signup');
  });

  it('leva para a verificação do celular quando o plano exige', async () => {
    const { navigate } = await render(() => Promise.resolve('needs-phone'));

    expect(navigate).toHaveBeenCalledWith('/verify-phone');
  });

  it('mostra falha de carregamento com opção de tentar de novo', async () => {
    const { profile, fixture, root } = await render(() => Promise.reject(new Error('rede')));

    expect(query(root, 'h1').textContent).toBe('javi-chat');
    expect(query(root, '[role="alert"]').textContent).toContain(
      'Não foi possível carregar sua conta.',
    );
    profile.ensure.mockResolvedValueOnce('ready');
    buttonByText(root, 'Tentar de novo').click();
    await settle(fixture);

    expect(query(root, 'app-chat')).toBeTruthy();
  });
});

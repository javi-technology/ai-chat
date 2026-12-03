import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AccountApi, ApiRequestError } from '../../core/api/account-api';
import { buttonByText, check, query } from '../../../testing/dom';
import { settle } from '../../../testing/fake-auth-gateway';
import { CompleteSignupPage } from './complete-signup-page';

async function render() {
  const api = { createProfile: vi.fn(() => Promise.resolve({})) };
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: AccountApi, useValue: api }],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(CompleteSignupPage);
  await fixture.whenStable();
  return { api, navigate, fixture, root: fixture.nativeElement as HTMLElement };
}

describe('CompleteSignupPage', () => {
  it('exige o aceite antes de criar o perfil', async () => {
    const { api, fixture, root } = await render();

    buttonByText(root, 'Continuar').click();
    await settle(fixture);

    expect(api.createProfile).not.toHaveBeenCalled();
    expect(query(root, '[role="alert"]').textContent).toContain('Aceite os termos');
  });

  it('cria o perfil com o aceite e segue para o início', async () => {
    const { api, navigate, fixture, root } = await render();

    check(root, 'input[name="terms"]');
    buttonByText(root, 'Continuar').click();
    await settle(fixture);

    expect(api.createProfile).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/');
  });

  it('mostra o erro da API', async () => {
    const { api, fixture, root } = await render();
    api.createProfile.mockRejectedValueOnce(
      new ApiRequestError('NETWORK_ERROR', 'Não foi possível falar com o servidor.', 0),
    );

    check(root, 'input[name="terms"]');
    buttonByText(root, 'Continuar').click();
    await settle(fixture);

    expect(query(root, '[role="alert"]').textContent).toContain(
      'Não foi possível falar com o servidor.',
    );
  });
});

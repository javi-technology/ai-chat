import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { AuthGateway } from '../../core/auth/auth-gateway';
import { buttonByText, input, query, type } from '../../../testing/dom';
import {
  FakeAuthGateway,
  VERIFIED_USER,
  authError,
  settle,
} from '../../../testing/fake-auth-gateway';
import { VerifyPhonePage } from './verify-phone-page';

async function render() {
  const auth = new FakeAuthGateway();
  auth.state.set({ ...VERIFIED_USER, phoneNumber: null });
  TestBed.configureTestingModule({
    providers: [provideRouter([]), { provide: AuthGateway, useValue: auth }],
  });
  const navigate = vi.spyOn(TestBed.inject(Router), 'navigateByUrl').mockResolvedValue(true);
  const fixture = TestBed.createComponent(VerifyPhonePage);
  await fixture.whenStable();
  return { auth, navigate, fixture, root: fixture.nativeElement as HTMLElement };
}

async function sendCode(fixture: { whenStable: () => Promise<unknown> }, root: HTMLElement) {
  type(root, 'input[name="phone"]', '(11) 99999-0000');
  buttonByText(root, 'Enviar código').click();
  await settle(fixture);
}

describe('VerifyPhonePage', () => {
  it('explica por que o Free pede o celular', async () => {
    const { root } = await render();

    expect(root.textContent).toContain('plano Free');
    expect(root.textContent).toContain('um celular por conta');
  });

  it('envia o SMS para o número normalizado, com o contêiner do reCAPTCHA', async () => {
    const { auth, fixture, root } = await render();

    await sendCode(fixture, root);

    expect(auth.sendPhoneCode).toHaveBeenCalledWith(
      '+5511999990000',
      query(root, '#recaptcha-container'),
    );
    expect(root.querySelector('input[name="code"]')).not.toBeNull();
  });

  it('recusa número inválido sem enviar SMS', async () => {
    const { auth, fixture, root } = await render();

    type(root, 'input[name="phone"]', '9999');
    buttonByText(root, 'Enviar código').click();
    await settle(fixture);

    expect(auth.sendPhoneCode).not.toHaveBeenCalled();
    expect(query(root, '[role="alert"]').textContent).toContain('Celular inválido.');
  });

  it('confirma o código e segue para o início', async () => {
    const { auth, navigate, fixture, root } = await render();
    await sendCode(fixture, root);

    type(root, 'input[name="code"]', ' 123456 ');
    buttonByText(root, 'Confirmar').click();
    await settle(fixture);

    expect(auth.confirmPhoneCode).toHaveBeenCalledWith('123456');
    expect(navigate).toHaveBeenCalledWith('/');
  });

  it('mostra o erro do código e preserva o que foi digitado', async () => {
    const { auth, navigate, fixture, root } = await render();
    auth.confirmPhoneCode.mockRejectedValueOnce(authError('auth/invalid-verification-code'));
    await sendCode(fixture, root);

    type(root, 'input[name="code"]', '000000');
    buttonByText(root, 'Confirmar').click();
    await settle(fixture);

    expect(query(root, '[role="alert"]').textContent).toContain('Código incorreto.');
    expect(input(root, 'input[name="code"]').value).toBe('000000');
    expect(navigate).not.toHaveBeenCalled();
  });

  it('avisa quando o celular já está em outra conta', async () => {
    const { auth, fixture, root } = await render();
    auth.sendPhoneCode.mockRejectedValueOnce(authError('auth/credential-already-in-use'));

    await sendCode(fixture, root);

    expect(query(root, '[role="alert"]').textContent).toContain(
      'Este celular já está ligado a outra conta.',
    );
    expect(input(root, 'input[name="phone"]').value).toBe('(11) 99999-0000');
  });

  it('desabilita o envio enquanto o SMS sai, para não enviar duas vezes', async () => {
    const { auth, fixture, root } = await render();
    auth.sendPhoneCode.mockReturnValueOnce(new Promise(() => {}));

    await sendCode(fixture, root);

    expect(buttonByText(root, 'Enviando…').disabled).toBe(true);
  });
});

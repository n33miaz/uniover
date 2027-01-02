import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { SessionState } from '../session/session-state';
import { networkProblem } from './api-problem';
import { AuthService } from './auth.service';
import {
  api,
  clean,
  field,
  fillAndSubmit,
  harness,
  notice,
  render,
  setupLoginPage,
  submitButton,
  submitForm,
  text,
  type,
} from './login.page.harness';

describe('LoginPage', () => {
  setupLoginPage();

  it('signs in, clears the password and goes home', async () => {
    api.login.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    const el = await render();
    await fillAndSubmit(el);
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/'));
    expect(api.login).toHaveBeenCalledWith('dono@exemplo.com', 'senha-boa');
    expect(TestBed.inject(SessionState).status()).toBe('authenticated');
  });

  it('trims the e-mail before sending', async () => {
    api.login.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    const el = await render();
    await fillAndSubmit(el, '  dono@exemplo.com ');
    await vi.waitFor(() => expect(api.login).toHaveBeenCalledWith('dono@exemplo.com', 'senha-boa'));
  });

  it('goes back to a safe next path', async () => {
    api.login.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    const el = await render('/entrar?next=%2Ftv');
    await fillAndSubmit(el);
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/tv'));
  });

  it.each([
    ['//evil.com', '%2F%2Fevil.com'],
    ['an absolute URL', 'https%3A%2F%2Fevil.com'],
    ['a backslash path', '%2F%5Cevil.com'],
  ])('ignores a malicious next (%s) and goes home', async (_label, encoded) => {
    api.login.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    const el = await render(`/entrar?next=${encoded}`);
    await fillAndSubmit(el);
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/'));
  });

  describe('validation', () => {
    it('does not scold while typing: a field only complains after losing focus', async () => {
      const el = await render();
      type(el, 'login-email', 'ana');
      harness.fixture.detectChanges();
      expect(el.querySelector('.error')).toBeNull();
      expect(field(el, 'login-email').hasAttribute('aria-invalid')).toBe(false);

      field(el, 'login-email').dispatchEvent(new Event('blur'));
      harness.fixture.detectChanges();
      expect(text(el, '#login-email-error')).toContain('Confira o e-mail');
      expect(field(el, 'login-email').getAttribute('aria-invalid')).toBe('true');
      expect(field(el, 'login-email').getAttribute('aria-describedby')).toBe('login-email-error');

      // Corrigir limpa o aviso na hora.
      type(el, 'login-email', 'ana@exemplo.com');
      harness.fixture.detectChanges();
      expect(el.querySelector('#login-email-error')).toBeNull();
    });

    it('an empty submit calls nothing, explains both fields and focuses the first invalid one', async () => {
      const el = await render();
      await submitForm(el);
      expect(api.login).not.toHaveBeenCalled();
      expect(text(el, '#login-email-error')).toBe('Informe o seu e-mail.');
      expect(text(el, '#login-password-error')).toBe('Informe a sua senha.');
      expect(document.activeElement).toBe(field(el, 'login-email'));
      // Sem faixa de erro: o aviso está em cada campo.
      expect(notice(el)).toBeNull();

      type(el, 'login-email', 'ana@exemplo.com');
      await submitForm(el);
      expect(document.activeElement).toBe(field(el, 'login-password'));
      expect(api.login).not.toHaveBeenCalled();
    });

    it('never disables the button just because a field is empty (it leads to the explanation)', async () => {
      const el = await render();
      expect(submitButton(el).disabled).toBe(false);
    });
  });

  describe('Caps Lock', () => {
    it('warns while the password field has Caps Lock on, and the warning is not an alert', async () => {
      const el = await render();
      const password = field(el, 'login-password');
      const key = new KeyboardEvent('keydown', { key: 'A', bubbles: true });
      key.getModifierState = (modifier: string) => modifier === 'CapsLock';
      password.dispatchEvent(key);
      harness.fixture.detectChanges();
      // A segunda região é a da senha (a primeira é a do e-mail, que nunca avisa).
      const region = el.querySelectorAll('.caps-slot')[1];
      expect(clean(region.textContent)).toContain('Caps Lock ligado');
      expect(region.getAttribute('role')).toBe('status');
      expect(notice(el)).toBeNull();
    });
  });

  describe('sending', () => {
    it('keeps the button disabled, with a spinner and the same label slot, while signing in', async () => {
      let finish!: (value: unknown) => void;
      api.login.mockReturnValue(new Promise((resolve) => (finish = resolve)));
      const el = await render();
      type(el, 'login-email', 'a@b.c');
      type(el, 'login-password', 'senha-boa');
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      harness.fixture.detectChanges();
      const submit = submitButton(el);
      expect(submit.disabled).toBe(true);
      expect(submit.textContent?.trim()).toBe('Entrando…');
      expect(submit.querySelector('.ui-spinner')?.getAttribute('aria-hidden')).toBe('true');

      // Um segundo envio no meio do primeiro não vai ao servidor.
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      expect(api.login).toHaveBeenCalledTimes(1);

      finish({ accessToken: 't', expiresIn: 600 });
      await harness.fixture.whenStable();
    });
  });

  it('skips the form for someone whose refresh cookie is still valid', async () => {
    api.refresh.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
    await render('/entrar?next=%2Ftv');
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/tv'));
  });

  it('follows the next path when a session that was still unconfirmed turns out to be open', async () => {
    api.refresh.mockRejectedValue(networkProblem());
    await render('/entrar?next=%2Ftv');
    await TestBed.inject(AuthService).init();
    await harness.fixture.whenStable();
    const session = TestBed.inject(SessionState);
    expect(session.status()).toBe('pending');
    expect(TestBed.inject(Router).url).toBe('/entrar?next=%2Ftv');

    session.setToken('t', 600);
    harness.fixture.detectChanges();
    await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/tv'));
  });
});

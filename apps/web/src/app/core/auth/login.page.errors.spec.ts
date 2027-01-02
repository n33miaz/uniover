import { TestBed } from '@angular/core/testing';
import { Router } from '@angular/router';
import { SessionState } from '../session/session-state';
import { ApiProblem, networkProblem } from './api-problem';
import { REFUSALS_BEFORE_WAIT_HINT } from './login.page';
import {
  api,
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

  describe('errors', () => {
    it('asks for the second factor after a correct password and sends it on retry', async () => {
      api.login.mockRejectedValueOnce(new ApiProblem(428, 'second-factor-required', 'x'));
      api.login.mockResolvedValueOnce({ accessToken: 't', expiresIn: 600 });
      const el = await render();
      await fillAndSubmit(el);
      expect(text(el)).toContain('Informe o código do autenticador');
      expect(field(el, 'login-factor').autocomplete).toBe('one-time-code');
      type(el, 'login-factor', '123456');
      await submitForm(el);
      expect(api.login).toHaveBeenLastCalledWith('dono@exemplo.com', 'senha-boa', '123456');
      await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/'));
    });
    it('shows one generic message for a wrong e-mail or password, in an alert that takes focus', async () => {
      api.login.mockRejectedValue(new ApiProblem(401, '', 'x'));
      const el = await render();
      await fillAndSubmit(el);
      expect(text(el)).toContain('E-mail ou senha incorretos.');
      expect(notice(el)?.getAttribute('role')).toBe('alert');
      expect(TestBed.inject(Router).url).toBe('/entrar');
      await vi.waitFor(() => expect(document.activeElement).toBe(notice(el)));
      // Os campos não dizem qual dos dois errou.
      expect(field(el, 'login-email').hasAttribute('aria-invalid')).toBe(false);
      expect(field(el, 'login-password').hasAttribute('aria-invalid')).toBe(false);
    });

    const WAIT_HINT = 'Depois de várias tentativas, espere alguns minutos antes de tentar de novo.';

    it('adds the advice to wait from the third refusal in a row, whatever the e-mail', async () => {
      api.login.mockRejectedValue(new ApiProblem(401, '', 'x'));
      const el = await render();
      for (const email of ['dono@exemplo.com', 'ninguem@exemplo.com']) {
        await fillAndSubmit(el, email);
        expect(text(el)).toBe('E-mail ou senha incorretos.');
      }
      for (const email of ['dono@exemplo.com', 'ninguem@exemplo.com']) {
        await fillAndSubmit(el, email);
        expect(text(el, '.messages .heading')).toBe('E-mail ou senha incorretos.');
        expect(text(el, '.messages .detail')).toBe(WAIT_HINT);
        // Só um conselho: nada de contagem nem de botão trancado.
        expect(el.querySelector('.wait')).toBeNull();
        expect(submitButton(el).disabled).toBe(false);
      }
    });

    it('takes the number of refusals before the advice from its parameter', async () => {
      TestBed.overrideProvider(REFUSALS_BEFORE_WAIT_HINT, { useValue: 1 });
      api.login.mockRejectedValue(new ApiProblem(401, '', 'x'));
      const el = await render();
      await fillAndSubmit(el);
      expect(text(el)).toContain(WAIT_HINT);
    });

    it('starts the count again when the password is accepted, and a lost connection does not count', async () => {
      const refused = new ApiProblem(401, '', 'x');
      api.login
        .mockRejectedValueOnce(refused)
        .mockRejectedValueOnce(refused)
        .mockRejectedValueOnce(networkProblem())
        .mockRejectedValueOnce(new ApiProblem(428, 'second-factor-required', 'x'))
        .mockRejectedValueOnce(refused)
        .mockRejectedValueOnce(refused)
        .mockRejectedValueOnce(networkProblem())
        .mockRejectedValueOnce(refused);
      const el = await render();
      const hinted: boolean[] = [];
      for (let i = 0; i < 8; i++) {
        await fillAndSubmit(el);
        hinted.push(text(el)!.includes(WAIT_HINT));
      }
      expect(hinted).toEqual([false, false, false, false, false, false, false, true]);
    });

    it('counts a refused confirmation code as a refused sign-in', async () => {
      api.login
        .mockRejectedValueOnce(new ApiProblem(428, 'second-factor-required', 'x'))
        .mockRejectedValueOnce(new ApiProblem(401, 'second-factor-invalid', 'x'))
        .mockRejectedValueOnce(new ApiProblem(401, 'second-factor-invalid', 'x'))
        .mockRejectedValueOnce(new ApiProblem(401, '', 'x'));
      const el = await render();
      for (let i = 0; i < 4; i++) await fillAndSubmit(el);
      expect(text(el)).toContain(WAIT_HINT);
    });

    it('says only "Acesso Pausado" when the owner paused the account, with no other detail', async () => {
      api.login.mockRejectedValue(new ApiProblem(401, 'guest-paused', 'x'));
      const el = await render();
      await fillAndSubmit(el);
      expect(notice(el)?.textContent?.trim()).toBe('Acesso Pausado');
      expect(text(el)).not.toContain('incorretos');
    });

    it('shows the pause notice when the session itself ended because of it', async () => {
      TestBed.inject(SessionState).markPaused();
      const el = await render();
      expect(text(el)).toContain('Acesso Pausado');
    });

    it('keeps what was typed after a refusal', async () => {
      api.login.mockRejectedValue(new ApiProblem(401, '', 'x'));
      const el = await render();
      await fillAndSubmit(el);
      expect(field(el, 'login-email').value).toBe('dono@exemplo.com');
      expect(field(el, 'login-password').value).toBe('senha-boa');
    });

    it.each([
      ['a 400', new ApiProblem(400, 'validation-failed', 'x'), 'Confira o e-mail e a senha'],
      ['no network', networkProblem(), 'Sem conexão com o servidor'],
      ['a server error', new ApiProblem(500, '', 'x'), 'Não foi possível entrar agora'],
    ])('shows a clear message for %s', async (_label, error, expected) => {
      api.login.mockRejectedValue(error);
      const el = await render();
      await fillAndSubmit(el);
      expect(text(el)).toContain(expected);
      expect(notice(el)?.getAttribute('role')).toBe('alert');
    });

    it('explains the limit per address without a countdown when the server gives no time', async () => {
      api.login.mockRejectedValue(new ApiProblem(429, 'rate-limited', 'x'));
      const el = await render();
      await fillAndSubmit(el);
      expect(text(el)).toContain('Muitas tentativas seguidas');
      expect(el.querySelector('.wait')).toBeNull();
      expect(submitButton(el).disabled).toBe(false);
    });
  });

  describe('limit per address', () => {
    // Só o relógio e o intervalo são falsos: o resto (promessas, renderização) segue real.
    const fakeClock = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });

    it('explains the limit, counts down and blocks new attempts', async () => {
      fakeClock();
      api.login.mockRejectedValue(new ApiProblem(429, 'rate-limited', 'x', null, null, 3));
      const el = await render();
      await fillAndSubmit(el);
      expect(text(el)).toContain('Muitas tentativas seguidas');
      expect(text(el, '.wait-time')).toBe('0:03');
      // O leitor de tela ouve a espera uma vez, em palavras; o número que anda fica fora da leitura.
      expect(el.querySelector('.wait')?.getAttribute('aria-hidden')).toBe('true');
      expect(text(el, 'app-auth-notice .ui-visually-hidden')).toBe('Tente de novo em 3 segundos.');
      expect(submitButton(el).disabled).toBe(true);
      const calls = api.login.mock.calls.length;
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      expect(api.login.mock.calls.length).toBe(calls);

      await vi.advanceTimersByTimeAsync(1_000);
      harness.fixture.detectChanges();
      expect(text(el, '.wait-time')).toBe('0:02');
      // Nada de reanunciar a cada segundo: o texto lido não muda.
      expect(text(el, 'app-auth-notice .ui-visually-hidden')).toBe('Tente de novo em 3 segundos.');
    });

    it('turns the limit message into a calm "ready" status by itself when the wait is over', async () => {
      fakeClock();
      api.login.mockRejectedValue(new ApiProblem(429, 'rate-limited', 'x', null, null, 2));
      const el = await render();
      await fillAndSubmit(el);
      expect(notice(el)?.getAttribute('role')).toBe('alert');

      await vi.advanceTimersByTimeAsync(2_000);
      harness.fixture.detectChanges();
      expect(submitButton(el).disabled).toBe(false);
      expect(notice(el)?.getAttribute('role')).toBe('status');
      expect(notice(el)?.dataset['tone']).toBe('ok');
      expect(text(el)).toContain('Pronto, você já pode tentar de novo.');
      expect(text(el)).not.toContain('Muitas tentativas seguidas');
      expect(el.querySelector('.wait')).toBeNull();
    });

    it('lets the user try again after the wait and clears the old message on the next attempt', async () => {
      fakeClock();
      api.login.mockRejectedValueOnce(new ApiProblem(429, 'rate-limited', 'x', null, null, 1));
      api.login.mockResolvedValueOnce({ accessToken: 't', expiresIn: 600 });
      const el = await render();
      await fillAndSubmit(el);
      await vi.advanceTimersByTimeAsync(1_000);
      harness.fixture.detectChanges();
      await submitForm(el);
      await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/'));
      expect(api.login).toHaveBeenCalledTimes(2);
    });
  });
});

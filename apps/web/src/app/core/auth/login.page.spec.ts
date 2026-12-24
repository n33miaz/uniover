import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { AppearanceService } from '../session/appearance.service';
import { SessionState } from '../session/session-state';
import { ApiProblem, networkProblem } from './api-problem';
import { AuthApi } from './auth-api';
import { AuthService } from './auth.service';
import { LoginPage, REFUSALS_BEFORE_WAIT_HINT } from './login.page';
import { QR_PANEL_CONFIG } from './qr/qr-login-panel';

@Component({ template: '' })
class Blank {}

describe('LoginPage', () => {
  const api = { login: vi.fn(), refresh: vi.fn(), me: vi.fn(), logout: vi.fn() };
  let harness: RouterTestingHarness;

  beforeEach(() => {
    localStorage.clear();
    api.login.mockReset();
    api.logout.mockReset().mockResolvedValue(undefined);
    api.refresh.mockReset().mockRejectedValue(new ApiProblem(401, '', 'x'));
    api.me.mockReset().mockResolvedValue({ id: '1', email: 'a@b.c', displayName: 'A' });
    openPage();
  });

  function openPage() {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'entrar', component: LoginPage },
          { path: 'tv', component: Blank },
          { path: '', component: Blank },
        ]),
        { provide: AuthApi, useValue: api },
      ],
    });
  }

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  async function render(url = '/entrar') {
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    return harness.routeNativeElement as HTMLElement;
  }

  // A tela usa o tema do sistema (troca de tema): a consulta simulada também aceita ouvintes.
  const media = (matches: boolean) => ({
    matches,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  });
  const field = (el: HTMLElement, id: string) => el.querySelector<HTMLInputElement>(`#${id}`)!;
  const type = (el: HTMLElement, id: string, value: string) => {
    const input = field(el, id);
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };
  const submitForm = async (el: HTMLElement) => {
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();
  };
  async function fillAndSubmit(
    el: HTMLElement,
    email = 'dono@exemplo.com',
    password = 'senha-boa',
  ) {
    type(el, 'login-email', email);
    type(el, 'login-password', password);
    await submitForm(el);
  }
  const clean = (value: string | null | undefined) => value?.replace(/\s+/g, ' ').trim();
  const text = (el: HTMLElement, selector = '.messages') =>
    clean(el.querySelector(selector)?.textContent);
  const submitButton = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.submit')!;
  const notice = (el: HTMLElement) => el.querySelector<HTMLElement>('app-auth-notice');

  it('keeps a single column on a phone, with a discreet forgot-password link under the form and no PC link', async () => {
    vi.stubGlobal('matchMedia', () => media(false));
    const el = await render();
    const layout = el.querySelector('app-auth-layout')!;
    expect(layout.classList.contains('with-aside')).toBe(false);
    expect(el.querySelector('app-qr-login')?.textContent?.trim()).toBe('');
    const forgot = el.querySelector<HTMLAnchorElement>('.pane a.forgot')!;
    expect(forgot.textContent?.trim()).toBe('Esqueci Minha Senha');
    // Discreto: um link de texto, não um botão da largura toda.
    expect(forgot.classList.contains('ui-btn')).toBe(false);
    expect(forgot.classList.contains('block')).toBe(false);
    expect(forgot.getAttribute('href')).toBe('/recuperar-senha');
    // Logo abaixo do formulário (e do "Entrar").
    expect(el.querySelector('.pane form + a.forgot')).toBe(forgot);
    expect(el.textContent).not.toContain('Conectar um PC');
    expect(el.querySelector('a[href="/conectar"]')).toBeNull();
  });

  it('puts the QR beside the form on a computer and asks for it with no tap, with no PC link or close button', async () => {
    vi.stubGlobal('matchMedia', () => media(true));
    const qrStart = vi.fn().mockReturnValue(new Promise(() => undefined));
    Object.assign(api, { qrStart });
    try {
      const el = await render();
      // A sessão é conferida (sem conta) antes de o QR ser pedido: algumas voltas do laço de eventos.
      for (let i = 0; i < 20 && !qrStart.mock.calls.length; i++) {
        await new Promise((resolve) => setTimeout(resolve));
        harness.fixture.detectChanges();
      }
      expect(qrStart).toHaveBeenCalledTimes(1);
      expect(el.querySelector('app-auth-layout')!.classList.contains('with-aside')).toBe(true);
      expect(el.querySelector('.pane form')).not.toBeNull();
      expect(el.querySelector('.pane app-qr-login')).toBeNull();
      expect(el.querySelector('app-qr-login .caption')?.textContent?.trim()).toBe('Entre com o QR');
      expect(el.textContent).not.toContain('Conectar um PC');
      expect(el.textContent).not.toContain('Fechar');
    } finally {
      Reflect.deleteProperty(api, 'qrStart');
    }
  });

  it('has labeled fields with the right autocomplete and keyboard hints, inside the shared frame', async () => {
    const el = await render();
    expect(el.querySelector('app-auth-layout main')).not.toBeNull();
    expect(el.querySelectorAll('h1')).toHaveLength(1);
    // O título "Entrar" fica só para o leitor de tela: o botão já diz o que a tela faz.
    expect(el.querySelector('h1')?.textContent?.trim()).toBe('Entrar');
    expect(el.querySelector('h1')?.classList.contains('ui-visually-hidden')).toBe(true);
    // Sem texto de apoio entre o título e os campos: "Entrar" e os dois campos já dizem o que fazer.
    expect(el.querySelector('h1 + *')?.tagName).toBe('FORM');
    expect(el.querySelector('label[for="login-email"]')?.textContent).toBe('E-mail');
    expect(el.querySelector('label[for="login-password"]')?.textContent).toBe('Senha');
    const email = field(el, 'login-email');
    const password = field(el, 'login-password');
    expect(email.autocomplete).toBe('username');
    expect(email.type).toBe('email');
    expect(email.getAttribute('inputmode')).toBe('email');
    expect(email.getAttribute('autocapitalize')).toBe('none');
    expect(email.getAttribute('autocorrect')).toBe('off');
    expect(email.spellcheck).toBe(false);
    expect(email.getAttribute('enterkeyhint')).toBe('next');
    expect(password.autocomplete).toBe('current-password');
    expect(password.type).toBe('password');
    expect(password.getAttribute('enterkeyhint')).toBe('go');
    expect(el.querySelector('a[href="/recuperar-senha"]')?.textContent).toContain(
      'Esqueci Minha Senha',
    );
    expect(el.textContent).not.toMatch(/lembrar de mim/i);
  });

  it('focuses the e-mail field on a mouse device', async () => {
    vi.stubGlobal('matchMedia', () => media(true));
    const el = await render();
    expect(document.activeElement).toBe(field(el, 'login-email'));
  });

  it('never steals focus on a touch screen (the keyboard would cover the page before it is read)', async () => {
    vi.stubGlobal('matchMedia', () => media(false));
    const el = await render();
    expect(document.activeElement).not.toBe(field(el, 'login-email'));
  });

  it('presses the submit button without taking focus from the field (so a warning cannot move it under the finger)', async () => {
    const el = await render();
    const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
    submitButton(el).dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
  });

  it('shows and hides the password with an accessible toggle', async () => {
    const el = await render();
    const toggle = el.querySelector<HTMLButtonElement>('.toggle')!;
    expect(toggle.getAttribute('aria-label')).toBe('Mostrar senha');
    toggle.click();
    harness.fixture.detectChanges();
    expect(field(el, 'login-password').type).toBe('text');
    expect(toggle.getAttribute('aria-pressed')).toBe('true');
    toggle.click();
    harness.fixture.detectChanges();
    expect(field(el, 'login-password').type).toBe('password');
  });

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

  describe('after leaving with no connection', () => {
    const WARNING =
      'Você saiu, mas o servidor ainda não confirmou. O app termina a saída quando a internet voltar.';
    /** O título e a explicação do aviso, como quem lê a tela. */
    const warning = (el: HTMLElement) =>
      [text(el, '.messages .heading'), text(el, '.messages .detail')].join(' ');

    /** Entra, sai sem rede a partir de uma tela do app e cai aqui. */
    async function leaveOffline() {
      api.login.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
      harness = await RouterTestingHarness.create();
      await harness.navigateByUrl('/tv');
      await TestBed.inject(AuthService).login('a@b.c', 'x');
      api.logout.mockRejectedValueOnce(networkProblem());
      await TestBed.inject(AuthService).logout();
      await harness.fixture.whenStable();
      harness.fixture.detectChanges();
      return harness.routeNativeElement as HTMLElement;
    }

    it('says the sign-out was not confirmed by the server after leaving the profile offline', async () => {
      const el = await leaveOffline();
      expect(TestBed.inject(Router).url).toBe('/entrar');
      expect(warning(el)).toBe(WARNING);
      expect(notice(el)?.getAttribute('data-tone')).toBe('warn');
    });

    it('stays on this page when the app opens again, and the warning goes once the server confirms', async () => {
      await leaveOffline();
      openPage();
      api.refresh.mockResolvedValue({ accessToken: 'only-to-leave', expiresIn: 600 });
      let confirm!: () => void;
      api.logout.mockReturnValueOnce(new Promise<void>((resolve) => (confirm = resolve)));

      const el = await render('/entrar?next=%2Ftv');
      await vi.waitFor(() => expect(api.logout).toHaveBeenLastCalledWith('only-to-leave'));
      harness.fixture.detectChanges();
      expect(warning(el)).toBe(WARNING);

      confirm();
      await vi.waitFor(() => {
        harness.fixture.detectChanges();
        expect(text(el)).toBe('');
      });
      expect(TestBed.inject(Router).url).toBe('/entrar?next=%2Ftv');
    });

    it('signs in by QR after the old session is ended, on a device whose sign-out was pending', async () => {
      await leaveOffline();
      openPage();
      const config = TestBed.inject(QR_PANEL_CONFIG);
      openPage();
      TestBed.overrideProvider(QR_PANEL_CONFIG, { useValue: { ...config, pollMs: 1 } });
      vi.stubGlobal('matchMedia', () => media(true));
      const asked: string[] = [];
      // As in the API: while the old session is alive, the QR is refused.
      let alive = true;
      let connected = false;
      api.refresh.mockImplementation(async () => {
        if (!connected) throw networkProblem();
        asked.push('refresh');
        return { accessToken: 'only-to-leave', expiresIn: 600 };
      });
      api.logout.mockImplementation(async () => {
        asked.push('logout');
        alive = false;
      });
      Object.assign(api, {
        qrStart: async () => ({ code: 'CODE', pollSecret: 's', expiresAt: '', expiresIn: 120 }),
        qrPoll: async () => ({
          status: 'approved',
          account: { displayName: 'Ana', email: 'ana@exemplo.com' },
        }),
        qrConfirm: async () => {
          asked.push('qr');
          if (alive) throw new ApiProblem(409, 'qr-session-open', 'x');
          return { status: 'approved', accessToken: 'jwt-qr', expiresIn: 600 };
        },
      });
      try {
        const el = await render('/entrar?next=%2Ftv');
        const confirm = await vi.waitFor(() => {
          harness.fixture.detectChanges();
          const button = el.querySelector<HTMLButtonElement>('app-qr-login button.primary');
          expect(button).not.toBeNull();
          return button!;
        });
        expect(asked).toEqual([]);

        connected = true;
        confirm.click();
        await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/tv'));
        expect(asked).toEqual(['refresh', 'logout', 'qr']);
        expect(TestBed.inject(SessionState).bearer()).toBe('jwt-qr');
      } finally {
        for (const name of ['qrStart', 'qrPoll', 'qrConfirm']) Reflect.deleteProperty(api, name);
      }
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

  it('switches the theme from the page with the saved appearance choice', async () => {
    vi.stubGlobal('matchMedia', () => media(false));
    const el = await render();
    const appearance = TestBed.inject(AppearanceService);
    const theme = el.querySelector<HTMLButtonElement>('app-theme-toggle button')!;
    expect(theme.getAttribute('aria-label')).toBe('Usar tema escuro');
    theme.click();
    harness.fixture.detectChanges();
    expect(appearance.preference()).toBe('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(theme.getAttribute('aria-label')).toBe('Usar tema claro');
    theme.click();
    harness.fixture.detectChanges();
    expect(appearance.preference()).toBe('light');
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    appearance.set('auto');
  });

  it('offers account creation and Google, both only announcing that they are coming, with no request', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const el = await render();
    const byText = (label: string) =>
      [...el.querySelectorAll<HTMLButtonElement>('button')].find(
        (b) => clean(b.textContent) === label,
      )!;
    const google = byText('Continuar com Google');
    const signUp = byText('Criar Conta');
    expect(google.type).toBe('button');
    expect(signUp.type).toBe('button');
    // A marca do Google segue as regras dela: o "G" de quatro cores, sem recolorir.
    const fills = [...google.querySelectorAll('svg path')].map((p) => p.getAttribute('fill'));
    expect(fills).toEqual(['#EA4335', '#4285F4', '#FBBC05', '#34A853']);
    const soon = el.querySelector<HTMLElement>('.soon')!;
    expect(soon.getAttribute('role')).toBe('status');
    expect(clean(soon.textContent)).toBe('');
    google.click();
    harness.fixture.detectChanges();
    expect(clean(soon.textContent)).toBe('Em breve.');
    signUp.click();
    harness.fixture.detectChanges();
    expect(clean(soon.textContent)).toBe('Em breve.');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(api.login).not.toHaveBeenCalled();
    expect(document.querySelector('script[src*="google"]')).toBeNull();
  });
});

import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ApiProblem, networkProblem } from './api-problem';
import { AuthApi } from './auth-api';
import { AuthService } from './auth.service';
import { AcceptInvitePage } from './accept-invite.page';

@Component({ template: '' })
class Blank {}

/** Segredo de teste no formato real (base64url de 32 bytes). */
const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCde';

describe('AcceptInvitePage', () => {
  const api = { acceptInvite: vi.fn(), me: vi.fn(), refresh: vi.fn() };
  let harness: RouterTestingHarness;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    api.acceptInvite.mockReset();
    api.refresh.mockReset().mockRejectedValue(new ApiProblem(401, '', 'x'));
    api.me
      .mockReset()
      .mockResolvedValue({ id: '1', email: 'ana@exemplo.com', displayName: 'Ana', role: 'guest' });
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'convite', component: AcceptInvitePage },
          { path: 'entrar', component: Blank },
          { path: 'tv', component: Blank },
          { path: 'conectar', component: Blank },
          // A Início é de toda conta, a do convidado também: sem guarda de papel, a rota `''` nunca redireciona a si mesma.
          { path: '', component: Blank },
        ]),
        { provide: AuthApi, useValue: api },
      ],
    });
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  async function render(url = `/convite#${SECRET}`) {
    // O app confirma a sessão na partida (inicializador); aqui ela acaba anônima, como para quem abre o link sem entrar.
    await TestBed.inject(AuthService).init();
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.fixture.detectChanges();
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();
    return harness.routeNativeElement as HTMLElement;
  }

  const field = (el: HTMLElement, id: string) => el.querySelector<HTMLInputElement>(`#${id}`)!;
  const type = (el: HTMLElement, id: string, value: string) => {
    const input = field(el, id);
    input.value = value;
    input.dispatchEvent(new Event('input'));
    harness.fixture.detectChanges();
  };
  const submitForm = async (el: HTMLElement) => {
    el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await harness.fixture.whenStable();
    harness.fixture.detectChanges();
  };
  async function fillAndSubmit(
    el: HTMLElement,
    email = 'ana@exemplo.com',
    password = 'uma-senha-longa',
    confirmation = password,
  ) {
    type(el, 'invite-email', email);
    type(el, 'invite-password', password);
    type(el, 'invite-confirmation', confirmation);
    await submitForm(el);
  }
  const clean = (value: string | null | undefined) => value?.replace(/\s+/g, ' ').trim();
  const text = (el: HTMLElement, selector: string) =>
    clean(el.querySelector(selector)?.textContent);
  const notice = (el: HTMLElement) => el.querySelector<HTMLElement>('app-auth-notice');

  describe('server refusals', () => {
    it.each([
      [new ApiProblem(400, '', 'x'), 'Confira o e-mail e a senha digitados.'],
      [networkProblem(), 'Sem conexão com o servidor.'],
      [new ApiProblem(500, '', 'x'), 'Não foi possível criar a conta agora.'],
    ])(
      'explains refusal %# in plain words, stays on the page and keeps what was typed',
      async (problem, message) => {
        api.acceptInvite.mockRejectedValue(problem);
        const el = await render();
        await fillAndSubmit(el);
        expect(text(el, 'app-auth-notice')).toContain(message);
        expect(notice(el)?.getAttribute('role')).toBe('alert');
        expect(TestBed.inject(Router).url).toBe('/convite');
        expect(field(el, 'invite-password').value).toBe('uma-senha-longa');
        await vi.waitFor(() => expect(document.activeElement).toBe(notice(el)));
      },
    );

    it('takes an already used e-mail (409) to the e-mail field, selected, and clears the message when edited', async () => {
      api.acceptInvite.mockRejectedValue(new ApiProblem(409, 'email-unavailable', 'x'));
      const el = await render();
      const select = vi.spyOn(HTMLInputElement.prototype, 'select');
      await fillAndSubmit(el);
      expect(el.querySelector('form')).not.toBeNull();
      // O campo repete o essencial; a faixa explica o que fazer (e o convite segue valendo).
      expect(text(el, '#invite-email-error')).toBe('Escolha outro e-mail.');
      expect(field(el, 'invite-email').getAttribute('aria-invalid')).toBe('true');
      await vi.waitFor(() => expect(document.activeElement).toBe(field(el, 'invite-email')));
      expect(select).toHaveBeenCalled();
      expect(notice(el)?.getAttribute('role')).toBe('alert');
      expect(notice(el)?.dataset['tone']).toBe('warn');
      expect(text(el, 'app-auth-notice .heading')).toBe('Este e-mail não pode ser usado.');
      expect(text(el, 'app-auth-notice .detail')).toContain('O seu convite continua valendo');

      // O mesmo e-mail não é reenviado; outro e-mail limpa o aviso.
      await submitForm(el);
      expect(api.acceptInvite).toHaveBeenCalledTimes(1);
      type(el, 'invite-email', 'outra@exemplo.com');
      expect(el.querySelector('#invite-email-error')).toBeNull();
      expect(notice(el)).toBeNull();
    });

    it('replaces the form with a dedicated state for an invite that no longer works (410)', async () => {
      api.acceptInvite.mockRejectedValue(new ApiProblem(410, 'invite-invalid', 'x'));
      const el = await render();
      await fillAndSubmit(el);
      expect(el.querySelector('form')).toBeNull();
      expect(el.querySelectorAll('h1')).toHaveLength(1);
      expect(text(el, 'h1')).toBe('Este convite não vale mais');
      // Só o título e o que fazer: a API não diz qual foi a causa (usado, vencido ou cancelado), então a tela não a afirma.
      expect(el.querySelector('app-auth-state .detail')).toBeNull();
      expect(text(el, 'app-auth-state .advice')).toContain('Peça um novo link');
      // O que fazer está dentro do bloco anunciado, para o leitor de tela ouvir os dois.
      expect(el.querySelector('[role="alert"] .advice')).not.toBeNull();
      expect(el.querySelector('[role="alert"]')?.textContent).toContain(
        'Este convite não vale mais',
      );
      expect(el.querySelector('a[href="/entrar"]')?.textContent).toContain('Já tenho conta');
      expect(TestBed.inject(Router).url).toBe('/convite');
      await vi.waitFor(() => expect(document.activeElement).toBe(el.querySelector('.copy')));
    });

    it('clears the expired (410) message when a new invite is pasted in the same tab', async () => {
      api.acceptInvite
        .mockRejectedValueOnce(new ApiProblem(410, 'invite-invalid', 'x'))
        .mockResolvedValue({ accessToken: 't', expiresIn: 600 });
      const el = await render();
      await fillAndSubmit(el);
      expect(el.textContent).toContain('Este convite não vale mais');

      const replacement = 'b'.repeat(43);
      await harness.navigateByUrl(`/convite#${replacement}`);
      harness.fixture.detectChanges();
      expect(el.textContent).not.toContain('Este convite não vale mais');

      await fillAndSubmit(el);
      expect(api.acceptInvite).toHaveBeenLastCalledWith(
        replacement,
        'ana@exemplo.com',
        'uma-senha-longa',
      );
    });

    describe('rate limit (429)', () => {
      const fakeClock = () =>
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });

      it('counts the wait down, blocks new sends and says the wait once in words', async () => {
        fakeClock();
        api.acceptInvite.mockRejectedValue(new ApiProblem(429, '', 'x', null, null, 30));
        const el = await render();
        await fillAndSubmit(el);
        expect(text(el, 'app-auth-notice')).toContain('Muitas tentativas seguidas');
        expect(text(el, '.wait-time')).toBe('0:30');
        expect(text(el, 'app-auth-notice .ui-visually-hidden')).toContain(
          'Tente de novo em 30 segundos.',
        );
        expect(el.querySelector<HTMLButtonElement>('.submit')!.disabled).toBe(true);
        const calls = api.acceptInvite.mock.calls.length;
        el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
        expect(api.acceptInvite.mock.calls.length).toBe(calls);

        await vi.advanceTimersByTimeAsync(10_000);
        harness.fixture.detectChanges();
        expect(text(el, '.wait-time')).toBe('0:20');
      });

      it('becomes a calm "ready" status by itself when the wait is over', async () => {
        fakeClock();
        api.acceptInvite.mockRejectedValue(new ApiProblem(429, '', 'x', null, null, 2));
        const el = await render();
        await fillAndSubmit(el);
        await vi.advanceTimersByTimeAsync(2_000);
        harness.fixture.detectChanges();
        expect(notice(el)?.getAttribute('role')).toBe('status');
        expect(text(el, 'app-auth-notice')).toBe('Pronto, você já pode tentar de novo.');
        expect(el.querySelector<HTMLButtonElement>('.submit')!.disabled).toBe(false);
      });

      it('keeps saying why the button is off when a new invite is pasted during the wait', async () => {
        fakeClock();
        const replacement = 'b'.repeat(43);
        api.acceptInvite
          .mockRejectedValueOnce(new ApiProblem(429, '', 'x', null, null, 30))
          .mockResolvedValue({ accessToken: 't', expiresIn: 600 });
        const el = await render();
        await fillAndSubmit(el);

        await vi.advanceTimersByTimeAsync(10_000);
        await harness.navigateByUrl(`/convite#${replacement}`);
        harness.fixture.detectChanges();
        expect(text(el, 'app-auth-notice')).toContain('Muitas tentativas seguidas');
        expect(text(el, '.wait-time')).toBe('0:20');
        expect(el.querySelector<HTMLButtonElement>('.submit')!.disabled).toBe(true);

        await vi.advanceTimersByTimeAsync(20_000);
        harness.fixture.detectChanges();
        expect(text(el, 'app-auth-notice')).toBe('Pronto, você já pode tentar de novo.');
        await fillAndSubmit(el);
        expect(api.acceptInvite).toHaveBeenLastCalledWith(
          replacement,
          'ana@exemplo.com',
          'uma-senha-longa',
        );
      });

      it('drops the "ready" status when a new invite is pasted after the wait', async () => {
        fakeClock();
        api.acceptInvite.mockRejectedValue(new ApiProblem(429, '', 'x', null, null, 2));
        const el = await render();
        await fillAndSubmit(el);
        await vi.advanceTimersByTimeAsync(2_000);
        await harness.navigateByUrl(`/convite#${'b'.repeat(43)}`);
        harness.fixture.detectChanges();
        expect(notice(el)).toBeNull();
      });

      it('explains the limit without a countdown when the server gives no time', async () => {
        api.acceptInvite.mockRejectedValue(new ApiProblem(429, '', 'x'));
        const el = await render();
        await fillAndSubmit(el);
        expect(text(el, 'app-auth-notice')).toContain('Muitas tentativas seguidas');
        expect(el.querySelector('.wait')).toBeNull();
        expect(el.querySelector<HTMLButtonElement>('.submit')!.disabled).toBe(false);
      });
    });
  });
});

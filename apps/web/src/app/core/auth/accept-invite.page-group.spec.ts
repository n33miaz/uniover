import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ApiProblem } from './api-problem';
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

  describe('live password requirements', () => {
    it('starts pending, with a different icon and spoken text (not only colour), then turns met', async () => {
      const el = await render();
      const rule = el.querySelector<HTMLElement>('.rule')!;
      expect(rule.dataset['state']).toBe('pending');
      expect(text(el, '.rule')).toMatch(/^Ao menos 10 caracteress*: pendente$/);
      expect(el.querySelector('.rules')?.getAttribute('aria-label')).toBe('Requisitos da senha');
      const pendingIcon = rule.querySelector('svg')!.innerHTML;

      type(el, 'invite-password', 'curta1');
      expect(rule.dataset['state']).toBe('pending');
      type(el, 'invite-password', 'dez-letras');
      expect(rule.dataset['state']).toBe('met');
      expect(text(el, '.rule')).toMatch(/^Ao menos 10 caracteress*: cumprido$/);
      expect(rule.querySelector('svg')!.innerHTML).not.toBe(pendingIcon);
      expect(rule.querySelector('.ui-visually-hidden')).not.toBeNull();
    });

    it('links the field to the requirements', async () => {
      const el = await render();
      expect(field(el, 'invite-password').getAttribute('aria-describedby')).toBe(
        'invite-password-rules',
      );
      expect(el.querySelector('#invite-password-rules')).not.toBeNull();
    });

    it.each([
      ['curta1', 1, 'Força: Fraca'],
      ['abcdefghij', 2, 'Força: Razoável'],
      ['abcdefghijklmn', 3, 'Força: Boa'],
      ['Uma-senha-bem-longa-9!', 4, 'Força: Forte'],
    ])('rates %j at level %i and says it in words (%s)', async (password, level, label) => {
      const el = await render();
      type(el, 'invite-password', password);
      expect(el.querySelector<HTMLElement>('.strength')?.dataset['level']).toBe(String(level));
      expect(text(el, '.strength-text')).toBe(label);
      // Os trechos coloridos são só desenho: o nome da força é o que se lê.
      expect(el.querySelector('.segments')?.getAttribute('aria-hidden')).toBe('true');
    });

    it('says nothing about the strength before there is a password', async () => {
      const el = await render();
      expect(el.querySelector('.strength')).toBeNull();
      type(el, 'invite-password', 'a');
      expect(el.querySelector('.strength')).not.toBeNull();
    });

    it('never blocks on strength: a weak but long enough password goes to the server', async () => {
      api.acceptInvite.mockResolvedValue({ accessToken: 't', expiresIn: 600 });
      const el = await render();
      await fillAndSubmit(el, 'ana@exemplo.com', 'aaaaaaaaaaaa');
      expect(api.acceptInvite).toHaveBeenCalledWith(SECRET, 'ana@exemplo.com', 'aaaaaaaaaaaa');
    });

    it('announces only what changed, once typing stops (no running commentary)', async () => {
      const el = await render();
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const region = () => text(el, 'p.ui-visually-hidden[role="status"]');
      expect(region()).toBe('');

      type(el, 'invite-password', 'a');
      type(el, 'invite-password', 'ab');
      type(el, 'invite-password', 'abc');
      vi.advanceTimersByTime(500);
      harness.fixture.detectChanges();
      expect(region()).toBe(''); // ainda digitando, e continua pendente: nada a dizer

      type(el, 'invite-password', 'abcdefghijkl');
      vi.advanceTimersByTime(100);
      harness.fixture.detectChanges();
      expect(region()).toBe(''); // a digitação acabou de mexer: espera parar
      vi.advanceTimersByTime(1_000);
      harness.fixture.detectChanges();
      expect(region()).toBe(
        'Requisito cumprido: ao menos 10 caracteres. Força da senha: Razoável.',
      );

      type(el, 'invite-confirmation', 'abcdefghijkl');
      vi.advanceTimersByTime(1_000);
      harness.fixture.detectChanges();
      expect(region()).toBe('As senhas conferem.');

      type(el, 'invite-password', 'abc');
      vi.advanceTimersByTime(1_000);
      harness.fixture.detectChanges();
      expect(region()).toBe('Requisito pendente: ao menos 10 caracteres. As senhas não conferem.');
    });
  });
});

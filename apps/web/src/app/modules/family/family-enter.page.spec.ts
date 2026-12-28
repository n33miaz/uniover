import {
  HttpBackend,
  HttpErrorResponse,
  HttpRequest,
  HttpResponse,
  provideHttpClient,
} from '@angular/common/http';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, throwError } from 'rxjs';
import { routes } from '../../app.routes';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import type { InstallEnvInput } from '../../core/pwa/install-env';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
import { UnsavedWork } from '../../core/pwa/unsaved-work';

@Component({ template: '' })
class Blank {}

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCde';
const OTHER = 'b'.repeat(43);
const LINK = `/convite?m=familia#${SECRET}`;
const TOKENS = { accessToken: 't', expiresIn: 600 };
const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0';
const MAC: InstallEnvInput = {
  userAgent: `Mozilla/5.0 (X11; Linux x86_64) ${CHROME} Safari/537.36`,
  uaPlatform: 'Linux',
  platform: 'Linux x86_64',
  maxTouchPoints: 0,
};
const ANDROID: InstallEnvInput = {
  userAgent: `Mozilla/5.0 (Linux; Android 14; SM-S711B) ${CHROME} Mobile Safari/537.36`,
  uaPlatform: 'Android',
  platform: 'Linux armv81',
  maxTouchPoints: 5,
};

describe('FamilyEnterPage', () => {
  const api = {
    refresh: vi.fn(),
    me: vi.fn(),
    acceptInvite: vi.fn(),
    acceptFamilyInvite: vi.fn(),
  };
  let harness: RouterTestingHarness;
  let requests: HttpRequest<unknown>[];
  /** What each route answers: a body, or a refusal. */
  let answers: Record<'preview' | 'accept', unknown>;

  const invite = (more = {}) => ({
    name: 'Família da Avó',
    kind: 'family',
    expiresAt: '2030-01-01T00:00:00Z',
    until: null,
    modules: ['module:shopping', 'module:tv', 'module:climate'],
    ...more,
  });
  const refusal = (status: number, kind: string) =>
    new HttpErrorResponse({ status, error: { type: `x/${kind}` } });
  const account = (permissions: string[] = []) => ({
    id: '1',
    email: 'ana@exemplo.com',
    displayName: 'Ana',
    displayNameConfirmed: true,
    role: 'guest',
    permissions,
  });
  const router = () => TestBed.inject(Router);

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    requests = [];
    answers = { preview: invite(), accept: { id: 'f1' } };
    for (const call of Object.values(api)) call.mockReset();
    api.refresh.mockResolvedValue(TOKENS);
    api.me.mockResolvedValue(account());
    api.acceptFamilyInvite.mockResolvedValue(TOKENS);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          ...routes.filter(({ path }) => path === 'convite'),
          { path: '**', component: Blank },
        ]),
        provideHttpClient(),
        {
          provide: HttpBackend,
          useValue: {
            handle: (request: HttpRequest<unknown>) => {
              requests.push(request);
              const answer = answers[request.url.split('/').at(-1) as 'preview' | 'accept'];
              return answer instanceof HttpErrorResponse
                ? throwError(() => answer)
                : of(new HttpResponse({ status: 200, body: answer }));
            },
          },
        },
        { provide: AuthApi, useValue: api },
        { provide: INSTALL_ENV, useValue: MAC },
      ],
    });
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  const anonymous = () => api.refresh.mockRejectedValue(new ApiProblem(401, '', 'x'));
  async function settle() {
    for (let i = 0; i < 4; i++) {
      harness.fixture.detectChanges();
      await harness.fixture.whenStable();
      await Promise.resolve();
    }
    harness.fixture.detectChanges();
  }
  async function go(url: string) {
    await harness.navigateByUrl(url);
    await settle();
    return harness.routeNativeElement as HTMLElement;
  }
  async function render(url = LINK) {
    await TestBed.inject(AuthService).init();
    harness = await RouterTestingHarness.create();
    return go(url);
  }
  const words = (el: Element | null | undefined) =>
    el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const screen = () => harness.routeNativeElement as HTMLElement;
  const button = (name: string) =>
    [...screen().querySelectorAll<HTMLElement>('button, a')].find((item) => words(item) === name);
  async function tap(name: string) {
    const found = button(name);
    if (!found) throw new Error(`"${name}" is not on the screen: ${words(screen())}`);
    found.click();
    await settle();
  }
  const arrive = (path: string) => vi.waitFor(() => expect(router().url).toBe(path));
  const called = (route: string) => requests.filter(({ url }) => url.endsWith(`/${route}`));
  const stored = () => JSON.stringify({ ...localStorage, ...sessionStorage });
  const notice = () => screen().querySelector('app-auth-notice');
  /** The title and the explanation, which are two lines of the notice. */
  const said = () => [...notice()!.querySelectorAll('.heading, .detail')].map(words).join(' ');
  function type(id: string, value: string) {
    const input = screen().querySelector<HTMLInputElement>(`#${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }
  async function create() {
    type('invite-name', ' Ana  Lima ');
    type('invite-email', 'ana@exemplo.com');
    type('invite-password', 'uma-senha-longa');
    screen()
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  }

  describe('the address', () => {
    it.each([`/convite?m=tv#${SECRET}`, `/convite#${SECRET}`, '/convite', '/convite?m=familias'])(
      'leaves %s to the page of today',
      async (url) => {
        anonymous();
        const el = await render(url);
        expect(el.matches('app-accept-invite-page')).toBe(true);
        expect(router().url).toBe('/convite'.concat(url.includes('#') ? '' : url.slice(8)));
      },
    );

    it('opens the page of the family with m=familia', async () => {
      expect((await render()).matches('app-family-enter-page')).toBe(true);
    });

    it('loses the secret at once, which is in no storage nor on the screen', async () => {
      const replaced = vi.spyOn(history, 'replaceState');
      const el = await render();
      expect(replaced).toHaveBeenCalledWith(null, '', '/convite?m=familia');
      expect(router().url).toBe('/convite?m=familia');
      expect(el.innerHTML + stored() + router().url).not.toContain(SECRET);
      expect(called('preview')[0].body).toEqual({ token: SECRET });
      expect(called('preview')[0].urlWithParams).not.toContain(SECRET);
    });

    it('holds an automatic reload while the secret waits', async () => {
      await render();
      expect(TestBed.inject(UnsavedWork).reasons()).toContain('secret');
      await go('/');
      expect(TestBed.inject(UnsavedWork).reasons()).not.toContain('secret');
    });

    it('asks for the link again when the page was reloaded or the link is cut', async () => {
      await render('/convite?m=familia');
      expect(said()).toBe('O convite se perdeu. Abra o link de novo.');
      await go('/convite?m=familia#curto');
      expect(said()).toBe('Este link não vale mais. Peça outro a quem convidou.');
      expect(requests).toEqual([]);
    });
  });

  describe('with an account', () => {
    it('shows the family, what comes and until when, and accepts nothing without the touch', async () => {
      vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 28, 10) });
      answers.preview = invite({ until: new Date(2027, 0, 4).toISOString() });
      const el = await render();
      expect(words(el.querySelector('h1'))).toBe('Família da Avó');
      expect(words(el)).toContain('Você vai usar TVs, Ar e Compras Até domingo, 23h59');
      expect(el.querySelector('form')).toBeNull();
      expect(called('accept')).toEqual([]);
    });

    it('never names a module that a family does not use', async () => {
      answers.preview = invite({ modules: ['module:videos', 'module:tv'] });
      const el = await render();
      expect(words(el)).toContain('Você vai usar TVs Para sempre');
      expect(words(el)).not.toContain('Vídeos');
    });

    it('enters with one touch, sends it once and opens the Início', async () => {
      await render();
      button('Entrar')!.click();
      button('Entrar')!.click();
      await settle();
      expect(called('accept').map(({ body }) => body)).toEqual([{ token: SECRET }]);
      await arrive('/');
      expect(TestBed.inject(UnsavedWork).reasons()).not.toContain('secret');
    });

    it.each([
      ['module:tv', '/tv'],
      ['module:pc', '/pc'],
      ['module:climate', '/ar'],
      ['module:shopping', '/compras'],
    ])('opens the only thing received: %s', async (module, path) => {
      answers.preview = invite({ modules: [module] });
      await render();
      const before = api.me.mock.calls.length;
      await tap('Entrar');
      // The permissions are read again first: the guard of the module asks them.
      expect(api.me.mock.calls.length).toBe(before + 1);
      await arrive(path);
    });

    it('takes a second link pasted in the same tab', async () => {
      await render();
      answers.preview = invite({ name: 'Família do Irmão' });
      const el = await go(`/convite?m=familia#${OTHER}`);
      expect(words(el.querySelector('h1'))).toBe('Família do Irmão');
      expect(router().url).toBe('/convite?m=familia');
      await tap('Entrar');
      expect(called('accept').map(({ body }) => body)).toEqual([{ token: OTHER }]);
    });

    it.each([
      [410, 'household-invite-invalid', 'Este link não vale mais. Peça outro a quem convidou.'],
      [409, 'household-full', 'A família já está completa. Avise quem convidou.'],
      [409, 'household-already-in', 'Você já está nesta família. O link é para outra pessoa.'],
      [409, 'household-too-many', 'Você está em famílias demais. Saia de uma e abra o link.'],
      [409, 'household-too-many-shares', 'Há coisas demais na família. Avise quem convidou.'],
      [403, 'household-not-allowed', 'Esta conta não pode entrar. Fale com quem convidou.'],
      [500, 'internal', 'Não deu certo. Tente de novo.'],
    ])('says what to do after %s %s', async (status, kind, text) => {
      await render();
      answers.accept = refusal(status, kind);
      await tap('Entrar');
      expect(said()).toBe(text);
      expect(notice()?.getAttribute('role')).toBe('alert');
      await vi.waitFor(() => expect(document.activeElement).toBe(notice()));
      expect(button('Entrar')).toBeUndefined();
    });

    it('tries a full family again with the same link', async () => {
      await render();
      answers.accept = refusal(409, 'household-full');
      await tap('Entrar');
      await tap('Tentar de Novo');
      answers.accept = { id: 'f1' };
      await tap('Entrar');
      expect(called('accept').at(-1)!.body).toEqual({ token: SECRET });
      // A refusal is kept by the API under its key: only a request with no answer repeats it.
      const keys = called('accept').map(({ headers }) => headers.get('Idempotency-Key'));
      expect(new Set(keys).size).toBe(2);
      await arrive('/');
    });

    it('keeps the button without signal, and repeats the same request', async () => {
      await render();
      answers.accept = new HttpErrorResponse({ status: 0 });
      await tap('Entrar');
      expect(words(notice())).toContain('Sem conexão com o servidor.');
      answers.accept = { id: 'f1' };
      await tap('Entrar');
      const keys = called('accept').map(({ headers }) => headers.get('Idempotency-Key'));
      expect(keys).toHaveLength(2);
      expect(keys[0]).toMatch(/^[0-9a-f-]{36}$/);
      expect(keys[1]).toBe(keys[0]);
      await arrive('/');
    });

    it('waits when there were too many tries', async () => {
      answers.preview = new HttpErrorResponse({ status: 429 });
      const el = await render();
      expect(words(notice())).toContain('Muitas tentativas seguidas.');
      answers.preview = invite();
      await tap('Tentar de Novo');
      expect(words(el.querySelector('h1'))).toBe('Família da Avó');
    });

    it('goes back to the choice of account when the session ends on the way', async () => {
      const el = await render();
      TestBed.inject(AuthService);
      answers.accept = refusal(401, 'unauthenticated');
      api.refresh.mockRejectedValue(new ApiProblem(401, '', 'x'));
      await TestBed.inject(AuthService).renew();
      await tap('Entrar');
      expect(button('Já tem conta? Entre nela.')).toBeDefined();
      expect(words(el)).not.toContain('Família da Avó');
    });
  });

  describe('without an account', () => {
    beforeEach(() => {
      anonymous();
    });

    it('says only what the invite is, with both ways on the page', async () => {
      const el = await render();
      expect(words(el.querySelector('h1'))).toBe('Convite de Família');
      expect(words(el)).toContain('Para usar as coisas de uma família.');
      expect(words(el)).toContain('Não tem? Crie aqui.');
      expect(requests).toEqual([]);
      const labels = [...el.querySelectorAll('form label')].map(words);
      expect(labels).toEqual(['Seu nome', 'E-mail', 'Senha']);
    });

    it('comes back from the sign-in to the same invite, which is never in the address', async () => {
      await render();
      await tap('Já tem conta? Entre nela.');
      expect(router().url).toBe('/entrar?next=%2Fconvite%3Fm%3Dfamilia');
      expect(stored()).not.toContain(SECRET);
      await TestBed.inject(AuthService).signInWithTokens(TOKENS);
      const el = await go('/convite?m=familia');
      expect(words(el.querySelector('h1'))).toBe('Família da Avó');
      expect(called('preview')[0].body).toEqual({ token: SECRET });
    });

    it('creates the account and opens the only thing received', async () => {
      api.me.mockResolvedValue(account(['module:pc']));
      await render();
      await create();
      expect(api.acceptFamilyInvite.mock.calls).toEqual([
        [SECRET, 'Ana Lima', 'ana@exemplo.com', 'uma-senha-longa'],
      ]);
      await arrive('/pc');
      expect(stored()).not.toContain(SECRET);
    });

    it('opens the Início when the new account received more than one', async () => {
      api.me.mockResolvedValue(account(['module:tv', 'module:shopping', 'tv:control']));
      await render();
      await create();
      await arrive('/');
    });

    it('ends in the last step of the invites, which survives a reload', async () => {
      TestBed.overrideProvider(INSTALL_ENV, { useValue: ANDROID });
      api.me.mockResolvedValue(account(['module:tv']));
      const el = await render();
      await create();
      expect(words(el.querySelector('h1'))).toBe('Tudo pronto');
      await go('/');
      const again = await go('/convite?m=familia');
      expect(router().url).toBe('/convite');
      expect(words(again.querySelector('h1'))).toBe('Tudo pronto');
      await tap('Usar no navegador');
      await arrive('/tv');
    });

    it('checks the fields on the device first', async () => {
      const el = await render();
      type('invite-password', 'curta');
      el.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
      expect(api.acceptFamilyInvite).not.toHaveBeenCalled();
      expect(words(el.querySelector('#invite-name-error'))).toBe('Escreva como devemos te chamar.');
      expect(document.activeElement?.id).toBe('invite-name');
    });

    it('takes a name that the server refuses to its field', async () => {
      api.acceptFamilyInvite.mockRejectedValue(
        new ApiProblem(400, '', 'x', null, null, null, { name: ['x'] }),
      );
      const el = await render();
      await create();
      expect(words(el.querySelector('#invite-name-error'))).toContain('Esse nome não pode');
      await vi.waitFor(() => expect(document.activeElement?.id).toBe('invite-name'));
      type('invite-name', 'Bia');
      await settle();
      expect(el.querySelector('#invite-name-error')).toBeNull();
    });

    it.each([
      [new ApiProblem(409, 'email-unavailable', 'x'), 'Este e-mail não pode ser usado.'],
      [networkProblem(), 'Sem conexão com o servidor.'],
      [new ApiProblem(429, '', 'x'), 'Muitas tentativas seguidas.'],
    ])('keeps the form after refusal %#', async (problem, text) => {
      api.acceptFamilyInvite.mockRejectedValue(problem);
      const el = await render();
      await create();
      expect(words(notice())).toContain(text);
      expect(el.querySelector<HTMLInputElement>('#invite-password')!.value).toBe('uma-senha-longa');
    });

    it.each([
      [410, 'household-invite-invalid', 'Este link não vale mais. Peça outro a quem convidou.'],
      [409, 'household-full', 'A família já está completa. Avise quem convidou.'],
    ])('leaves the form after %s %s', async (status, kind, text) => {
      api.acceptFamilyInvite.mockRejectedValue(new ApiProblem(status, kind, 'x'));
      const el = await render();
      await create();
      expect(said()).toBe(text);
      expect(el.querySelector('form')).toBeNull();
    });

    it.each([
      [409, 'household-new-accounts-limit'],
      [403, 'household-not-allowed'],
    ])('offers the sign-in when the link creates no account: %s %s', async (status, kind) => {
      api.acceptFamilyInvite.mockRejectedValue(new ApiProblem(status, kind, 'x'));
      await render();
      await create();
      expect(said()).toBe('Este link não cria contas. Entre com a sua conta.');
      await tap('Entrar com Minha Conta');
      expect(router().url).toBe('/entrar?next=%2Fconvite%3Fm%3Dfamilia');
      expect(TestBed.inject(UnsavedWork).reasons()).toContain('secret');
    });
  });
});

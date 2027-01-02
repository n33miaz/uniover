import {
  HttpBackend,
  HttpErrorResponse,
  HttpHeaders,
  HttpRequest,
  HttpResponse,
  provideHttpClient,
} from '@angular/common/http';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, Routes, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { of, throwError } from 'rxjs';
import { routes } from '../../app.routes';
import { ApiProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { APP_HANDOVER_ENV } from '../../core/native/app-handover/app-handover.service';
import type { InstallEnvInput } from '../../core/pwa/install-env';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
import { UnsavedWork } from '../../core/pwa/unsaved-work';

@Component({ template: '' })
class Blank {}

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCde';
const OTHER = 'b'.repeat(43);
const TOKENS = { accessToken: 't', expiresIn: 600 };
const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0';
const LINUX: InstallEnvInput = {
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
const PC_ID = '00000000-0000-4000-8000-000000000021';
const TV_ID = '00000000-0000-4000-8000-000000000011';
/** What a link of a PC says in itself, after the secret. */
const about = (value: object) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');

/** The links of things of today: the address, the route that accepts, the field of the secret and where each one goes. */
const THINGS = [
  {
    path: '/tv/convite',
    route: 'tv/share-links/accept',
    field: 'secret',
    title: 'Uma TV para Você',
    button: 'Aceitar a TV',
    answer: { tvId: TV_ID, name: 'TV da Sala' },
    end: '/tv',
    forbidden: 'Sua conta ainda não usa a TV.',
  },
  {
    path: '/pc/convite',
    route: 'pc/share-links/accept',
    field: 'secret',
    title: 'Um PC para Você',
    button: 'Aceitar o PC',
    answer: { pcId: PC_ID, name: 'Mesa', scopes: ['control', 'screen'] },
    end: '/pc',
    forbidden: 'Sua conta ainda não usa o PC.',
  },
  {
    path: '/compras/convite',
    route: 'shopping/group/invites/accept',
    field: 'token',
    title: 'Convite para as Compras',
    button: null,
    answer: {},
    end: '/compras',
    forbidden: 'Sua conta ainda não usa as Compras.',
  },
];

describe('the links of today, in the page of the family', () => {
  const api = { refresh: vi.fn(), me: vi.fn(), acceptInvite: vi.fn(), previewInvite: vi.fn() };
  let harness: RouterTestingHarness;
  let requests: HttpRequest<unknown>[];
  let answer: unknown;

  const providers = () => {
    // The guards of the shell are not what is tested: each destination is an empty page.
    const pages: Routes = routes.filter(({ path }) => /(^|\/)convite$/.test(path ?? ''));
    return [
      provideRouter([...pages, { path: '**', component: Blank }]),
      provideHttpClient(),
      {
        provide: HttpBackend,
        useValue: {
          handle: (request: HttpRequest<unknown>) => {
            requests.push(request);
            if (!request.url.endsWith('/accept')) {
              return throwError(() => new HttpErrorResponse({ status: 404 }));
            }
            return answer instanceof HttpErrorResponse
              ? throwError(() => answer)
              : of(new HttpResponse({ status: 200, body: answer }));
          },
        },
      },
      { provide: AuthApi, useValue: api },
      { provide: INSTALL_ENV, useValue: LINUX },
    ];
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    requests = [];
    answer = {};
    for (const call of Object.values(api)) call.mockReset();
    api.refresh.mockResolvedValue(TOKENS);
    api.me.mockResolvedValue(account());
    api.acceptInvite.mockResolvedValue(TOKENS);
    api.previewInvite.mockResolvedValue({ expiresAt: '2030-01-01T00:00:00Z' });
    TestBed.configureTestingModule({ providers: providers() });
  });
  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    vi.restoreAllMocks();
  });

  const account = (more = {}) => ({
    id: '1',
    email: 'ana@exemplo.com',
    displayName: 'Ana',
    displayNameConfirmed: true,
    role: 'guest',
    permissions: ['module:tv', 'module:pc', 'module:shopping'],
    ...more,
  });
  const anonymous = () => api.refresh.mockRejectedValue(new ApiProblem(401, '', 'x'));
  const refusal = (status: number, kind = 'x') =>
    new HttpErrorResponse({ status, error: { type: `x/${kind}` } });
  const router = () => TestBed.inject(Router);
  const screen = () => harness.routeNativeElement as HTMLElement;
  const words = (el: Element | null | undefined) =>
    el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const title = () => words(screen().querySelector('h1'));
  const said = () =>
    [...screen().querySelectorAll('app-auth-notice .heading, app-auth-notice .detail')]
      .map(words)
      .join(' ');
  const accepted = () => requests.filter(({ url }) => url.endsWith('/accept'));
  const stored = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]);
  const holds = () => TestBed.inject(UnsavedWork).reasons().includes('secret');
  const arrive = (path: string) => vi.waitFor(() => expect(router().url).toBe(path));
  async function settle() {
    for (let i = 0; i < 6; i++) {
      harness.fixture.detectChanges();
      await harness.fixture.whenStable();
      await Promise.resolve();
    }
    harness.fixture.detectChanges();
  }
  async function go(url: string) {
    await harness.navigateByUrl(url);
    await settle();
    return screen();
  }
  async function render(url: string) {
    await TestBed.inject(AuthService).init();
    harness = await RouterTestingHarness.create();
    return go(url);
  }
  async function tap(name: string) {
    const found = [...screen().querySelectorAll<HTMLElement>('button, a')].find(
      (item) => words(item) === name,
    );
    if (!found) throw new Error(`"${name}" is not on the screen: ${words(screen())}`);
    found.click();
    await settle();
  }

  it.each(['/convite', '/tv/convite', '/pc/convite', '/compras/convite', '/convite?m=familia'])(
    'opens the one page at %s',
    async (path) => {
      expect((await render(path)).matches('app-family-enter-page')).toBe(true);
    },
  );

  describe.each(THINGS)('$path', (link) => {
    const open = () => render(`${link.path}#${SECRET}`);
    /** The list is entered by the link itself; the others ask for a touch. */
    const accept = () => (link.button ? tap(link.button) : settle());

    it('accepts a valid link by its old route and opens the thing', async () => {
      answer = link.answer;
      const el = await open();
      if (link.button) {
        expect(accepted()).toEqual([]);
        expect(title()).toBe(link.title);
        expect(el.querySelector('form')).toBeNull();
      }
      await accept();
      expect(accepted().map(({ url, body }) => [url, body])).toEqual([
        [`/api/v1/${link.route}`, { [link.field]: SECRET }],
      ]);
      await arrive(link.end);
      expect(holds()).toBe(false);
      expect(stored()).not.toContain(SECRET);
    });

    it('refuses one that is over, and lets the secret go', async () => {
      answer = refusal(410);
      await open();
      await accept();
      expect(said()).toBe('Este link não vale mais. Peça outro a quem convidou.');
      expect(router().url).toBe(link.path);
      expect(holds()).toBe(false);
    });

    it('sends nothing for a link that is cut', async () => {
      await render(`${link.path}#curto`);
      expect(said()).toBe('Este link não vale mais. Peça outro a quem convidou.');
      expect(requests).toEqual([]);
      expect(words(screen())).not.toContain('curto');
    });

    it('takes the secret off the address at once, and stores it nowhere', async () => {
      const replaced = vi.spyOn(history, 'replaceState');
      answer = refusal(500);
      await open();
      expect(replaced).toHaveBeenCalledWith(null, '', link.path);
      expect(router().url).toBe(link.path);
      expect(screen().innerHTML + stored()).not.toContain(SECRET);
      expect(requests.map(({ urlWithParams }) => urlWithParams).join()).not.toContain(SECRET);
    });

    it('asks for the sign-in first, and comes back to the same link', async () => {
      anonymous();
      answer = link.answer;
      await open();
      await arrive(`/entrar?next=${encodeURIComponent(link.path)}`);
      expect(holds()).toBe(true);
      expect(stored()).not.toContain(SECRET);
      expect(requests).toEqual([]);
      await TestBed.inject(AuthService).signInWithTokens(TOKENS);
      await go(link.path);
      await accept();
      expect(accepted().map(({ body }) => body)).toEqual([{ [link.field]: SECRET }]);
      await arrive(link.end);
    });

    it('asks the name of a new account first, and comes back to the same link', async () => {
      api.me.mockResolvedValue(account({ displayNameConfirmed: false }));
      await open();
      await arrive(`/boas-vindas?next=${encodeURIComponent(link.path)}`);
      expect(holds()).toBe(true);
      expect(requests).toEqual([]);
    });

    it('forgets the link when the person leaves for another screen', async () => {
      answer = refusal(500);
      await open();
      await go('/');
      expect(holds()).toBe(false);
      await go(link.path);
      expect(said()).toBe('O convite se perdeu. Abra o link de novo.');
    });

    it('tells an account without the module, without naming anybody', async () => {
      answer = refusal(403, 'forbidden');
      await open();
      await accept();
      expect(said()).toContain(link.forbidden);
      expect(holds()).toBe(false);
    });

    it('keeps the link without signal, and tries it again', async () => {
      answer = refusal(0);
      await open();
      await accept();
      expect(said()).toContain('Sem conexão com o servidor.');
      expect(holds()).toBe(true);
      answer = link.answer;
      await tap(link.button ?? 'Tentar de Novo');
      expect(accepted()).toHaveLength(2);
      await arrive(link.end);
    });

    it('goes back to the sign-in when the session ends on the way', async () => {
      answer = refusal(500);
      await open();
      await accept();
      answer = refusal(401);
      anonymous();
      await TestBed.inject(AuthService).renew();
      await tap('Tentar de Novo');
      if (link.button && router().url === link.path) await accept();
      await arrive(`/entrar?next=${encodeURIComponent(link.path)}`);
      expect(holds()).toBe(true);
    });

    it('is not the link of another address', async () => {
      answer = refusal(500);
      await open();
      const other = link.path === '/tv/convite' ? '/pc/convite' : '/tv/convite';
      await go(other);
      expect(said()).toBe('O convite se perdeu. Abra o link de novo.');
    });
  });

  it('puts the TV of the link in use', async () => {
    answer = THINGS[0].answer;
    await render(`/tv/convite#${SECRET}`);
    await tap('Aceitar a TV');
    await arrive('/tv');
    expect(stored()).toContain(TV_ID);
  });

  it('puts the PC of the link in use, with whose it is and its limits', async () => {
    answer = THINGS[1].answer;
    const text = about({ pc: 'Mesa', owner: 'Bia', scopes: ['control', 'screen'] });
    const el = await render(`/pc/convite#${SECRET}.${text}`);
    expect(words(el)).toContain('Bia compartilhou Mesa com você.');
    expect([...el.querySelectorAll('li')].map(words)).toEqual([
      'Usar o mouse, o teclado e a mídia',
      'Ver a tela',
    ]);
    await tap('Aceitar o PC');
    await arrive('/pc');
    expect(accepted()[0].body).toEqual({ secret: SECRET });
    const kept = localStorage.getItem('uniover.pc.shared.v1.1') ?? '';
    expect(JSON.parse(kept)).toEqual([
      { id: PC_ID, name: 'Mesa', shared: true, ownerName: 'Bia', scopes: ['control', 'screen'] },
    ]);
  });

  it('says in general words what a link that names nothing is for', async () => {
    const el = await render(`/pc/convite#${SECRET}.nada`);
    expect(words(el)).toContain('Alguém compartilhou um PC com você.');
    expect(el.querySelector('li')).toBeNull();
  });

  it('keeps the link of a PC while its time of use is over', async () => {
    answer = refusal(403, 'usage-time');
    await render(`/pc/convite#${SECRET}`);
    await tap('Aceitar o PC');
    expect(said()).toBe('Seu tempo de PC acabou por agora. Tente de novo mais tarde.');
    expect(holds()).toBe(true);
  });

  it.each([
    [
      'shopping-member-in-another-group',
      'Você já tem uma lista com itens ou compras registradas. Tire todos os itens da lista ou saia dela em Família e abra o link de novo.',
      false,
    ],
    ['shopping-group-changed', 'A situação mudou.', true],
  ])('says what to do in the list after %s', async (kind, text, kept) => {
    answer = refusal(409, kind);
    await render(`/compras/convite#${SECRET}`);
    expect(said()).toContain(text);
    expect(holds()).toBe(kept);
  });

  it('shows the wait of the server also to another link of the list', async () => {
    answer = new HttpErrorResponse({
      status: 429,
      headers: new HttpHeaders({ 'Retry-After': '30' }),
    });
    await render(`/compras/convite#${SECRET}`);
    expect(said()).toContain('Muitas tentativas seguidas.');
    await go(`/compras/convite#${OTHER}`);
    expect(said()).toContain('Muitas tentativas seguidas.');
    expect(accepted()).toHaveLength(1);
    expect(holds()).toBe(true);
  });

  describe('/convite', () => {
    beforeEach(() => {
      anonymous();
      api.me.mockResolvedValue(account());
    });
    async function create() {
      for (const [id, value] of [
        ['invite-email', 'ana@exemplo.com'],
        ['invite-password', 'uma-senha-longa'],
        ['invite-confirmation', 'uma-senha-longa'],
      ]) {
        const input = screen().querySelector<HTMLInputElement>(`#${id}`)!;
        input.value = value;
        input.dispatchEvent(new Event('input'));
      }
      screen()
        .querySelector('form')!
        .dispatchEvent(new Event('submit', { cancelable: true }));
      await settle();
    }

    it('creates the account of a valid link and goes to the module it names', async () => {
      const el = await render(`/convite?m=tv#${SECRET}`);
      expect(router().url).toBe('/convite');
      expect(title()).toBe('Criar Conta');
      expect(words(el)).toContain('Seu convite para usar TV: crie a conta e entre em seguida.');
      expect(el.innerHTML + stored()).not.toContain(SECRET);
      await create();
      expect(api.acceptInvite).toHaveBeenCalledWith(SECRET, 'ana@exemplo.com', 'uma-senha-longa');
      expect(title()).toBe('Tudo pronto');
      await vi.waitFor(() => expect(router().url).toBe('/tv'), { timeout: 3_000 });
      expect(stored()).not.toContain(SECRET);
    });

    it('shows the form without waiting for the server, also with a session', async () => {
      api.refresh.mockReturnValue(new Promise(() => undefined));
      harness = await RouterTestingHarness.create();
      await harness.navigateByUrl(`/convite#${SECRET}`);
      harness.fixture.detectChanges();
      expect(screen().querySelector('form')).not.toBeNull();
      expect(holds()).toBe(true);
    });

    it('says when the invite is over, with the way to the sign-in', async () => {
      api.acceptInvite.mockRejectedValue(new ApiProblem(410, 'invite-invalid', 'x'));
      await render(`/convite#${SECRET}`);
      await create();
      expect(title()).toBe('Este convite não vale mais');
      expect(words(screen().querySelector('[role="alert"]'))).toContain('Peça um novo link');
      expect(screen().querySelector('form')).toBeNull();
      expect(holds()).toBe(false);
      await tap('Já tenho conta: entrar');
      expect(router().url).toBe('/entrar');
    });

    it.each([
      ['/convite', 'Convite não encontrado'],
      ['/convite#curto', 'Convite incompleto'],
    ])('explains %s', async (url, heading) => {
      await render(url);
      expect(title()).toBe(heading);
      expect(router().url).toBe('/convite');
      expect(holds()).toBe(false);
    });

    it('does not outlive its page: leaving lets the secret go', async () => {
      await render(`/convite#${SECRET}`);
      expect(holds()).toBe(true);
      await go('/entrar');
      expect(holds()).toBe(false);
    });

    it('takes another link opened in the same tab', async () => {
      await render(`/convite?m=tv#${SECRET}`);
      await go(`/convite#${OTHER}`);
      expect(words(screen())).toContain('Seu convite para o UniOver');
      await create();
      expect(api.acceptInvite.mock.calls[0][0]).toBe(OTHER);
    });

    it('waits in the last step on Android, and comes back to it without the app', async () => {
      const on = () => {
        TestBed.overrideProvider(INSTALL_ENV, { useValue: ANDROID });
        TestBed.overrideProvider(APP_HANDOVER_ENV, {
          useValue: { userAgent: ANDROID.userAgent, topLevel: true, automated: false },
        });
      };
      on();
      await render(`/convite?m=tv#${SECRET}`);
      await create();
      expect(title()).toBe('Tudo pronto');
      expect(stored()).not.toContain(SECRET);

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({ providers: providers() });
      on();
      api.refresh.mockResolvedValue(TOKENS);
      const el = await render('/convite?sem-app=1');
      expect(title()).toBe('Tudo pronto');
      expect(words(el)).toContain('O app ainda não está neste aparelho.');
      expect(router().url).toBe('/convite');
      await tap('Usar no navegador');
      await arrive('/tv');
    });

    it('ends the last step when the account leaves this browser', async () => {
      sessionStorage.setItem('uniover.invite-ready', 'tv');
      await render('/convite');
      expect(title()).toBe('Convite não encontrado');
      expect(sessionStorage).toHaveLength(0);
    });
  });
});

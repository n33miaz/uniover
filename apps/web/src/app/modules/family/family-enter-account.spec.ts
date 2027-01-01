import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../app.routes';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { AuthApi } from '../../core/auth/auth-api';
import { AuthService } from '../../core/auth/auth.service';
import { INSTALL_ENV } from '../../core/pwa/install-hint.service';
import { SessionState } from '../../core/session/session-state';

@Component({ template: '' })
class Blank {}

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCde';
const ACCOUNT = `/convite#${SECRET}`;
const FAMILY = `/convite?m=familia#${SECRET}`;
const ANA = '0199aaaa-0000-7000-8000-000000000001';
const BIA = '0199aaaa-0000-7000-8000-000000000002';
const QUESTION = 'Você Já Entrou';
const tokenOf = (id: string) => ({
  accessToken: `h.${btoa(JSON.stringify({ sub: id }))}.s`,
  expiresIn: 600,
});
const person = (id: string, more = {}) => ({
  id,
  email: id === ANA ? 'ana@exemplo.com' : 'bia@exemplo.com',
  displayName: id === ANA ? 'Ana' : 'Bia',
  displayNameConfirmed: true,
  role: 'guest',
  permissions: [],
  ...more,
});

/** The account that is open in this browser when an invite arrives, and who will see the new one. */
describe('FamilyEnterPage and the accounts', () => {
  const api = {
    refresh: vi.fn(),
    me: vi.fn(),
    logout: vi.fn(),
    acceptInvite: vi.fn(),
    previewInvite: vi.fn(),
    acceptFamilyInvite: vi.fn(),
  };
  let harness: RouterTestingHarness;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    for (const call of Object.values(api)) call.mockReset();
    api.refresh.mockResolvedValue(tokenOf(ANA));
    api.me.mockImplementation(async (token: string) =>
      person(token === tokenOf(BIA).accessToken ? BIA : ANA),
    );
    api.acceptInvite.mockResolvedValue(tokenOf(BIA));
    api.previewInvite.mockResolvedValue({ expiresAt: '2030-01-01T00:00:00Z' });
    api.acceptFamilyInvite.mockResolvedValue(tokenOf(BIA));
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          ...routes.filter(({ path }) => path === 'convite'),
          { path: '**', component: Blank },
        ]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AuthApi, useValue: api },
        {
          provide: INSTALL_ENV,
          useValue: {
            userAgent: 'X11; Linux',
            uaPlatform: 'Linux',
            platform: '',
            maxTouchPoints: 0,
          },
        },
      ],
    });
  });

  afterEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  const anonymous = () => api.refresh.mockRejectedValue(new ApiProblem(401, '', 'x'));
  const session = () => TestBed.inject(SessionState);
  const screen = () => harness.routeNativeElement as HTMLElement;
  const words = (el: Element | null | undefined) =>
    el?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
  const title = () => words(screen().querySelector('h1'));
  const seen = () => [...screen().querySelectorAll('app-family-enter-who p')].map(words);

  async function settle() {
    for (let i = 0; i < 5; i++) {
      harness.fixture.detectChanges();
      await harness.fixture.whenStable();
      await Promise.resolve();
    }
    harness.fixture.detectChanges();
  }
  async function go(url: string) {
    await harness.navigateByUrl(url);
    await settle();
  }
  async function render(url: string) {
    await TestBed.inject(AuthService).init();
    harness = await RouterTestingHarness.create();
    await go(url);
  }
  async function preview() {
    TestBed.inject(HttpTestingController)
      .expectOne(({ url }) => url.endsWith('/household/invites/preview'))
      .flush({
        name: 'Família da Avó',
        kind: 'family',
        expiresAt: '2030-01-01T00:00:00Z',
        until: null,
        modules: ['module:tv'],
      });
    await settle();
  }
  async function tap(name: string) {
    const found = [...screen().querySelectorAll<HTMLElement>('button, a')].find(
      (item) => words(item) === name,
    );
    if (!found) throw new Error(`"${name}" is not on the screen: ${words(screen())}`);
    found.click();
    await settle();
  }
  function type(id: string, value: string) {
    const input = screen().querySelector<HTMLInputElement>(`#${id}`)!;
    input.value = value;
    input.dispatchEvent(new Event('input'));
  }
  async function create() {
    type('invite-email', 'bia@exemplo.com');
    type('invite-password', 'uma-senha-longa');
    if (screen().querySelector('#invite-confirmation')) {
      type('invite-confirmation', 'uma-senha-longa');
    } else type('invite-name', 'Bia');
    screen()
      .querySelector('form')!
      .dispatchEvent(new Event('submit', { cancelable: true }));
    await settle();
  }

  it('accepting an invite puts the new account in the place of the open one, without signing it out', async () => {
    await TestBed.inject(AuthService).init();
    expect(session().user()?.id).toBe(ANA);
    await TestBed.inject(AuthService).acceptInvite(SECRET, 'bia@exemplo.com', 'uma-senha-longa');
    expect(session().user()?.id).toBe(BIA);
    expect(api.logout).not.toHaveBeenCalled();
  });

  describe('the invite of an account, with somebody signed in', () => {
    it('says with which account, by name and e-mail, before any form', async () => {
      await render(ACCOUNT);
      expect(title()).toBe(QUESTION);
      expect(words(screen())).toContain('Ana');
      expect(words(screen())).toContain('ana@exemplo.com');
      expect(screen().querySelector('form')).toBeNull();
      expect(screen().querySelectorAll('.ui-btn.primary')).toHaveLength(1);
      expect(document.activeElement).toBe(screen().querySelector('h1'));
    });

    it('goes back to the app with the same account, and the invite is not used', async () => {
      await render(ACCOUNT);
      await tap('Voltar ao App');
      await vi.waitFor(() => expect(TestBed.inject(Router).url).toBe('/'));
      expect(session().user()?.id).toBe(ANA);
      expect(api.acceptInvite).not.toHaveBeenCalled();
    });

    it('goes on to the form and only then creates the new account', async () => {
      await render(ACCOUNT);
      await tap('Criar Conta Nova');
      expect(title()).toBe('Criar Conta');
      expect(document.activeElement).toBe(screen().querySelector('h1'));
      expect(session().user()?.id).toBe(ANA);
      await create();
      expect(api.acceptInvite).toHaveBeenCalledTimes(1);
      expect(title()).toBe('Tudo pronto');
    });

    it('asks again for another link', async () => {
      await render(ACCOUNT);
      await tap('Criar Conta Nova');
      await go(`/convite#${'b'.repeat(43)}`);
      expect(title()).toBe(QUESTION);
    });

    it('asks, and keeps what was typed, when another tab signs in with the form open', async () => {
      anonymous();
      await render(ACCOUNT);
      expect(title()).toBe('Criar Conta');
      type('invite-email', 'bia@exemplo.com');
      await TestBed.inject(AuthService).signInWithTokens(tokenOf(ANA));
      await settle();
      expect(title()).toBe(QUESTION);
      await tap('Criar Conta Nova');
      expect(screen().querySelector<HTMLInputElement>('#invite-email')!.value).toBe(
        'bia@exemplo.com',
      );
    });

    it('does not send the form while it is not known who is signed in', async () => {
      let answer!: (tokens: unknown) => void;
      api.refresh.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      void TestBed.inject(AuthService).init();
      harness = await RouterTestingHarness.create();
      await go(ACCOUNT);
      expect(title()).toBe('Criar Conta');
      await create();
      expect(api.acceptInvite).not.toHaveBeenCalled();
      answer(tokenOf(ANA));
      await vi.waitFor(async () => {
        await settle();
        expect(title()).toBe(QUESTION);
      });
      expect(api.acceptInvite).not.toHaveBeenCalled();
    });

    it('asks without the server too, with the name this browser remembers', async () => {
      session().setToken(tokenOf(ANA).accessToken, 600);
      session().setUser(person(ANA) as never);
      const hints = { ...localStorage };
      TestBed.resetTestingModule();
      Object.assign(localStorage, hints);
      TestBed.configureTestingModule({
        providers: [
          provideRouter([
            ...routes.filter(({ path }) => path === 'convite'),
            { path: '**', component: Blank },
          ]),
          provideHttpClient(),
          provideHttpClientTesting(),
          { provide: AuthApi, useValue: api },
        ],
      });
      api.refresh.mockRejectedValue(networkProblem());
      await render(ACCOUNT);
      expect(title()).toBe(QUESTION);
      expect(words(screen())).toContain('Ana');
    });
  });

  it('opens the form at once for who never signed in here, also without the server', async () => {
    api.refresh.mockRejectedValue(networkProblem());
    await render(ACCOUNT);
    expect(title()).toBe('Criar Conta');
    expect(screen().querySelector('form')).not.toBeNull();
  });

  describe('the invite of a family', () => {
    it('says with which account the person enters', async () => {
      await render(FAMILY);
      await preview();
      expect(words(screen().querySelector('.account'))).toBe('Ana ana@exemplo.com');
      expect(document.activeElement).toBe(screen().querySelector('h1'));
    });

    it('does not create an account over the one that another tab opened', async () => {
      anonymous();
      await render(FAMILY);
      expect(title()).toBe('Convite de Família');
      await TestBed.inject(AuthService).signInWithTokens(tokenOf(ANA));
      await create();
      expect(api.acceptFamilyInvite).not.toHaveBeenCalled();
      await preview();
      expect(words(screen().querySelector('.account'))).toBe('Ana ana@exemplo.com');
    });
  });

  describe('who sees what', () => {
    const USE =
      'Quem administra vê o seu uso e as suas atividades, e pode limitar o tempo de TV e PC, pausar ou remover a conta. Você vê o seu uso em Perfil.';
    const COMPUTER =
      'De um computador seu, o administrador vê se está ligado e o registro técnico do programa (horários, erros e comandos). Pode ligar o computador, reiniciar ou atualizar o programa e remover a conexão. Sem você compartilhar, não vê a tela, os arquivos nem o que você digita.';
    const FAMILY_SEES =
      'A família vê o seu nome, e quem convidou pode mudar ou tirar o seu acesso.';
    const INVITER_SEES =
      'Quem convidou vê o tempo de uso e o que você faz nas TVs e PCs que compartilhar com você.';

    it('comes before the form of a new account', async () => {
      anonymous();
      await render(ACCOUNT);
      expect(words(screen().querySelector('app-family-enter-who h2'))).toBe('Quem Vê o Quê');
      expect(seen()).toEqual([USE, COMPUTER]);
      expect(screen().querySelector('details')!.open).toBe(false);
      const block = screen().querySelector('app-family-enter-who')!;
      expect(
        block.compareDocumentPosition(screen().querySelector('.submit')!) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    });

    it('also says what the family sees, in the link of a family', async () => {
      anonymous();
      await render(FAMILY);
      expect(seen()).toEqual([FAMILY_SEES, INVITER_SEES, USE, COMPUTER]);
      expect(screen().querySelector('details')!.open).toBe(true);
    });

    it('tells the administrator only about the family', async () => {
      api.me.mockResolvedValue(person(ANA, { role: 'owner' }));
      await render(FAMILY);
      await preview();
      expect(seen()).toEqual([FAMILY_SEES, INVITER_SEES]);
    });

    it('says in the link of a family that who invited sees the usage and the activity', async () => {
      anonymous();
      await render(FAMILY);
      expect(seen()).toContain(INVITER_SEES);
    });

    it('uses no dash nor emoji', async () => {
      anonymous();
      await render(ACCOUNT);
      expect(words(screen())).not.toMatch(/[–—]|\p{Extended_Pictographic}/u);
    });
  });
});

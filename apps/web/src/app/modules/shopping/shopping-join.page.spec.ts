import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, UrlTree, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { ApiProblem, networkProblem } from '../../core/auth/api-problem';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { JOIN_PATH, JOIN_SECRET_KEY, ShoppingJoinPage } from './shopping-join.page';
import { ShoppingPeopleApi } from './shopping-people-api';

@Component({ template: '' })
class Blank {}

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
const OTHER = 'ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-zyxwv';

describe('ShoppingJoinPage', () => {
  let tokens: string[];
  let outcome: unknown;
  let status: 'anonymous' | 'authenticated' | 'pending';
  let welcome: boolean;
  let replaced: string[];
  let harness: RouterTestingHarness;
  /** O que acontece enquanto o pedido está no ar (a sessão que termina, outro link que chega). */
  let during: ((token: string) => void | Promise<void>) | null;

  async function open(url: string): Promise<HTMLElement> {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'compras/convite', component: ShoppingJoinPage },
          { path: 'compras', component: Blank },
          { path: 'entrar', component: Blank },
          { path: 'boas-vindas', component: Blank },
          { path: '', component: Blank },
        ]),
        {
          provide: ShoppingPeopleApi,
          useValue: {
            acceptInvite: async (token: string) => {
              tokens.push(token);
              await during?.(token);
              if (outcome) throw outcome;
              return { id: 'g1', isOwner: false };
            },
          },
        },
        {
          provide: AuthService,
          useFactory: () => {
            const router = TestBed.inject(Router);
            const tree = (path: string) => (next: string) =>
              router.createUrlTree([path], { queryParams: { next } });
            return {
              init: async () => undefined,
              ensureUser: async () => undefined,
              status: () => status,
              loginUrlTree: tree('/entrar') as (next: string) => UrlTree,
              welcomeUrlTree: tree('/boas-vindas') as (next: string) => UrlTree,
            };
          },
        },
        { provide: SessionState, useValue: { needsWelcome: () => welcome } },
      ],
    });
    harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    return settle();
  }

  async function settle(): Promise<HTMLElement> {
    // A tela navega mais de uma vez (limpa o endereço, depois entra ou segue): espera tudo assentar.
    for (let round = 0; round < 3; round++) {
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
    harness.detectChanges();
    return harness.fixture.nativeElement as HTMLElement;
  }

  async function signInAfterOpening(secret: string): Promise<void> {
    status = 'anonymous';
    await open(`/compras/convite#${secret}`);
    expect(tokens).toEqual([]);
    expect(url()).toBe('/entrar?next=%2Fcompras%2Fconvite');
    expect(stored()).toBe(secret);
    status = 'authenticated';
  }

  /** A aba recarregada: um app novo no endereço limpo, só com o que ficou no armazenamento. */
  function reload(): Promise<HTMLElement> {
    TestBed.resetTestingModule();
    return open(JOIN_PATH);
  }

  function blockStorage(...methods: ('getItem' | 'setItem' | 'removeItem')[]): void {
    for (const method of methods) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new DOMException('blocked', 'SecurityError');
      });
    }
  }

  const url = () => TestBed.inject(Router).url;
  const stored = () => sessionStorage.getItem(JOIN_SECRET_KEY);

  beforeEach(() => {
    tokens = [];
    outcome = null;
    during = null;
    status = 'authenticated';
    welcome = false;
    replaced = [];
    sessionStorage.clear();
    const original = history.replaceState.bind(history);
    vi.spyOn(history, 'replaceState').mockImplementation((data, unused, target) => {
      replaced.push(String(target));
      original(data, unused, target);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    sessionStorage.clear();
  });

  it('sends the secret of the fragment, takes it off the address and goes to Compras', async () => {
    await open(`/compras/convite#${SECRET}`);
    expect(tokens).toEqual([SECRET]);
    expect(replaced[0]).toBe(JOIN_PATH);
    expect(stored()).toBeNull();
    expect(url()).toBe('/compras');
  });

  it('without a session it keeps the secret in this tab and goes to the login with a clean next', async () => {
    status = 'anonymous';
    await open(`/compras/convite#${SECRET}`);
    expect(tokens).toEqual([]);
    expect(replaced[0]).toBe(JOIN_PATH);
    expect(url()).toBe('/entrar?next=%2Fcompras%2Fconvite');
    expect(url()).not.toContain(SECRET);
    expect(stored()).toBe(SECRET);
  });

  it('a session that turns out to be signed out goes to the login and keeps the secret', async () => {
    status = 'pending';
    during = () => {
      status = 'anonymous';
    };
    outcome = new ApiProblem(401, 'unauthorized', 'x');
    await open(`/compras/convite#${SECRET}`);
    expect(tokens).toEqual([SECRET]);
    expect(url()).toBe('/entrar?next=%2Fcompras%2Fconvite');
    expect(stored()).toBe(SECRET);
  });

  it('a session still unconfirmed stays on the screen and keeps the secret for a later login', async () => {
    status = 'pending';
    outcome = new ApiProblem(401, 'unauthorized', 'x');
    const el = await open(`/compras/convite#${SECRET}`);
    expect(url()).toBe(JOIN_PATH);
    expect(el.textContent).toContain('Não deu certo');
    expect(stored()).toBe(SECRET);
  });

  it('a new link pasted over a refused one joins with the new secret', async () => {
    outcome = new ApiProblem(410, 'shopping-invite-invalid', 'x');
    const el = await open(`/compras/convite#${SECRET}`);
    expect(el.textContent).toContain('não vale mais');
    outcome = null;
    replaced = [];
    await TestBed.inject(Router).navigateByUrl(`/compras/convite#${OTHER}`);
    await settle();
    expect(tokens).toEqual([SECRET, OTHER]);
    expect(replaced).toContain(JOIN_PATH);
    expect(url()).toBe('/compras');
    expect(stored()).toBeNull();
  });

  it('a late refusal of the previous link does not touch the new one', async () => {
    let refuse = (): void => undefined;
    during = (token) => {
      if (token === OTHER) throw networkProblem();
      return new Promise<void>((_, reject) => {
        refuse = () => reject(new ApiProblem(410, 'shopping-invite-invalid', 'x'));
      });
    };
    await open(`/compras/convite#${SECRET}`);
    await TestBed.inject(Router).navigateByUrl(`/compras/convite#${OTHER}`);
    await settle();
    refuse();
    const el = await settle();
    expect(tokens).toEqual([SECRET, OTHER]);
    expect(el.textContent).toContain('Sem sinal');
    expect(url()).toBe(JOIN_PATH);
    expect(stored()).toBe(OTHER);
  });

  it('a new account answers the name first, without the secret in the address', async () => {
    welcome = true;
    await open(`/compras/convite#${SECRET}`);
    expect(tokens).toEqual([]);
    expect(url()).toBe('/boas-vindas?next=%2Fcompras%2Fconvite');
    expect(stored()).toBe(SECRET);
  });

  it('back from the login it reads the secret, erases it and then joins', async () => {
    await signInAfterOpening(SECRET);
    await TestBed.inject(Router).navigateByUrl(JOIN_PATH);
    await settle();
    expect(tokens).toEqual([SECRET]);
    expect(stored()).toBeNull();
    expect(url()).toBe('/compras');
  });

  it('a fresh link wins over a secret left in the tab', async () => {
    await signInAfterOpening(OTHER);
    await TestBed.inject(Router).navigateByUrl(`/compras/convite#${SECRET}`);
    await settle();
    expect(tokens).toEqual([SECRET]);
  });

  it('a reload after a network failure joins with the secret kept in the tab', async () => {
    outcome = networkProblem();
    await open(`/compras/convite#${SECRET}`);
    expect(tokens).toEqual([SECRET]);
    outcome = null;
    await reload();
    expect(tokens).toEqual([SECRET, SECRET]);
    expect(url()).toBe('/compras');
    expect(stored()).toBeNull();
  });

  it('a reload while still signed out asks for the login again and keeps the secret', async () => {
    status = 'anonymous';
    await open(`/compras/convite#${SECRET}`);
    await reload();
    expect(tokens).toEqual([]);
    expect(url()).toBe('/entrar?next=%2Fcompras%2Fconvite');
    expect(stored()).toBe(SECRET);
  });

  it('ignores a secret left in the tab when the storage is blocked', async () => {
    sessionStorage.setItem(JOIN_SECRET_KEY, SECRET);
    blockStorage('getItem', 'setItem', 'removeItem');
    const el = await open(JOIN_PATH);
    expect(tokens).toEqual([]);
    expect(url()).toBe(JOIN_PATH);
    expect(el.textContent).toContain('não vale mais');
  });

  it('with the storage blocked a signed-out visitor still gets the login with a clean address', async () => {
    status = 'anonymous';
    blockStorage('getItem', 'setItem', 'removeItem');
    await open(`/compras/convite#${SECRET}`);
    expect(replaced[0]).toBe(JOIN_PATH);
    expect(url()).toBe('/entrar?next=%2Fcompras%2Fconvite');
  });

  it('a secret that cannot be erased does not stop the way into Compras', async () => {
    blockStorage('removeItem');
    await open(`/compras/convite#${SECRET}`);
    expect(tokens).toEqual([SECRET]);
    expect(url()).toBe('/compras');
  });

  it('a fragment that is not a secret is dropped from the address and never stored', async () => {
    await open('/compras/convite#<script>');
    expect(replaced[0]).toBe(JOIN_PATH);
    expect(stored()).toBeNull();
    expect(tokens).toEqual([]);
  });

  it.each([
    [new ApiProblem(410, 'shopping-invite-invalid', 'x'), 'não vale mais', null],
    [
      new ApiProblem(409, 'shopping-member-in-another-group', 'x'),
      'Tire todos os itens da lista',
      null,
    ],
    [
      new ApiProblem(409, 'shopping-group-changed', 'x'),
      'A situação mudou. Tente de novo.',
      SECRET,
    ],
    [new ApiProblem(403, 'forbidden', 'x'), 'ainda não usa as Compras', null],
    [networkProblem(), 'Sem sinal', SECRET],
  ])('explains a refusal plainly (%s)', async (problem, message, kept) => {
    outcome = problem;
    const el = await open(`/compras/convite#${SECRET}`);
    expect(el.textContent).toContain(message);
    // O roteador também esqueceu o fragmento: uma navegação que falhe não o devolve à barra.
    expect(url()).toBe(JOIN_PATH);
    // Só uma resposta definitiva apaga o segredo: com "Tentar de Novo" à vista ele ainda pode ter de passar pelo login.
    expect(stored()).toBe(kept);
  });

  it('retries with the same secret after a network failure', async () => {
    outcome = networkProblem();
    const el = await open(`/compras/convite#${SECRET}`);
    outcome = null;
    (el.querySelector('button') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(tokens).toEqual([SECRET, SECRET]);
  });

  it('a group that changed under the request does not ask to empty a list, and offers to try again', async () => {
    outcome = new ApiProblem(409, 'shopping-group-changed', 'x');
    const el = await open(`/compras/convite#${SECRET}`);
    expect(el.textContent).not.toContain('Tire todos os itens');
    outcome = null;
    (el.querySelector('button') as HTMLButtonElement).click();
    await new Promise((resolve) => setTimeout(resolve));
    expect(tokens).toEqual([SECRET, SECRET]);
  });

  it('without a secret it asks nothing of the server', async () => {
    const el = await open('/compras/convite');
    expect(tokens).toEqual([]);
    expect(el.textContent).toContain('não vale mais');
  });
});

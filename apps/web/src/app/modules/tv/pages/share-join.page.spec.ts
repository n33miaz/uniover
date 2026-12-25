import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, UrlTree, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../../app.routes';
import { ApiProblem, networkProblem } from '../../../core/auth/api-problem';
import { AuthService } from '../../../core/auth/auth.service';
import { SessionState } from '../../../core/session/session-state';
import { TvSelection } from '../data/tv-selection';
import { TvShareApi } from '../data/tv-share-api';
import { SHARE_JOIN_PATH, TvShareSecret } from '../data/tv-share-secret';
import { ShareJoinPage } from './share-join.page';

@Component({ template: '' })
class Blank {}

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
const OTHER = 'ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-zyxwv';

describe('ShareJoinPage', () => {
  let sent: string[];
  let outcome: unknown;
  let status: 'anonymous' | 'authenticated';
  let welcome: boolean;
  let signIn: string;
  let harness: RouterTestingHarness;
  const prefer = vi.fn();

  const settle = async (): Promise<HTMLElement> => {
    for (let round = 0; round < 3; round++) {
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
    harness.detectChanges();
    return harness.fixture.nativeElement as HTMLElement;
  };

  const open = async (url: string): Promise<HTMLElement> => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'tv/convite', component: ShareJoinPage },
          { path: 'tv', component: Blank },
          { path: 'entrar', component: Blank },
          { path: 'entrar-cancelado', component: Blank, canActivate: [() => false] },
          { path: 'boas-vindas', component: Blank },
          { path: '', component: Blank },
        ]),
        {
          provide: TvShareApi,
          useValue: {
            accept: async (secret: string) => {
              sent.push(secret);
              if (outcome) throw outcome;
              return { tvId: 't9', name: 'Sala' };
            },
          },
        },
        { provide: TvSelection, useValue: { prefer } },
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
              loginUrlTree: tree(signIn) as (next: string) => UrlTree,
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
  };

  const accept = async (root: HTMLElement): Promise<HTMLElement> => {
    root.querySelector<HTMLButtonElement>('button')!.click();
    return settle();
  };
  const url = () => TestBed.inject(Router).url;
  const kept = () => TestBed.inject(TvShareSecret).read();

  beforeEach(() => {
    sent = [];
    outcome = null;
    status = 'authenticated';
    welcome = false;
    signIn = '/entrar';
    prefer.mockReset();
    sessionStorage.clear();
    localStorage.clear();
  });
  // Nenhum caminho da tela deixa o segredo no armazenamento do navegador.
  afterEach(() => {
    const saved = JSON.stringify([{ ...sessionStorage }, { ...localStorage }]);
    expect(saved).not.toContain(SECRET);
    expect(saved).not.toContain(OTHER);
  });

  it('has its route before the shell and with no guard to see the secret', async () => {
    const index = routes.findIndex((route) => route.path === 'tv/convite');
    expect(index).toBeGreaterThanOrEqual(0);
    expect(index).toBeLessThan(routes.findIndex((route) => route.children));
    expect(routes[index].canMatch).toBeUndefined();
    expect(routes[index].canActivate).toBeUndefined();
    expect(await routes[index].loadComponent!()).toBe(ShareJoinPage);
  });

  it('asks first, then sends the secret of the fragment and opens the shared TV', async () => {
    const root = await open(`/tv/convite#${SECRET}`);
    expect(sent).toEqual([]);
    expect(url()).toBe(SHARE_JOIN_PATH);
    await accept(root);
    expect(sent).toEqual([SECRET]);
    expect(prefer).toHaveBeenCalledWith('t9');
    expect(kept()).toBeNull();
    expect(url()).toBe('/tv');
  });

  it('keeps the secret in memory through the sign-in, never in the address', async () => {
    status = 'anonymous';
    await open(`/tv/convite#${SECRET}`);
    expect(url()).toBe('/entrar?next=%2Ftv%2Fconvite');
    expect(kept()).toBe(SECRET);
    expect(sent).toEqual([]);
  });

  it('asks a new account for its name first', async () => {
    welcome = true;
    await open(`/tv/convite#${SECRET}`);
    expect(url()).toBe('/boas-vindas?next=%2Ftv%2Fconvite');
    expect(kept()).toBe(SECRET);
  });

  it('back from the sign-in it accepts with the kept secret', async () => {
    status = 'anonymous';
    await open(`/tv/convite#${SECRET}`);
    status = 'authenticated';
    await TestBed.inject(Router).navigateByUrl('/tv/convite');
    await accept(await settle());
    expect(sent).toEqual([SECRET]);
  });

  it('after a page reload it asks to open the link again', async () => {
    const root = await open('/tv/convite');
    expect(root.textContent).toContain('Abra o link de novo');
    expect(root.querySelector('button')).toBeNull();
    expect(sent).toEqual([]);
  });

  it('keeps the secret when another redirect to the sign-in overtakes its own', async () => {
    status = 'anonymous';
    signIn = '/entrar-cancelado';
    await open(`/tv/convite#${SECRET}`);
    expect(url()).toBe(SHARE_JOIN_PATH);
    expect(kept()).toBe(SECRET);
  });

  it('lets go of the secret when the sign-in screen cannot open', async () => {
    status = 'anonymous';
    signIn = '/nao-abre';
    const root = await open(`/tv/convite#${SECRET}`);
    expect(root.textContent).toContain('Abra o link de novo');
    expect(kept()).toBeNull();
  });

  it('a new link opened in the same tab replaces the previous one', async () => {
    await open(`/tv/convite#${SECRET}`);
    await TestBed.inject(Router).navigateByUrl(`/tv/convite#${OTHER}`);
    await accept(await settle());
    expect(sent).toEqual([OTHER]);
  });

  it.each([
    [new ApiProblem(410, 'tv-share-link-invalid', 'x'), 'não vale mais', null],
    [new ApiProblem(403, 'forbidden', 'x'), 'ainda não usa a TV', null],
    [networkProblem(), 'Sem sinal', SECRET],
    [new ApiProblem(429, 'rate-limited', 'x'), 'Não deu certo', SECRET],
  ])('explains a refusal plainly (%s)', async (problem, text, left) => {
    outcome = problem;
    const root = await accept(await open(`/tv/convite#${SECRET}`));
    expect(root.textContent).toContain(text);
    expect(kept()).toBe(left);
    expect(url()).toBe(SHARE_JOIN_PATH);
  });

  it('keeps the button in its place while it accepts, so the card does not jump', async () => {
    outcome = networkProblem();
    const root = await open(`/tv/convite#${SECRET}`);
    const button = root.querySelector<HTMLButtonElement>('button')!;
    button.click();
    harness.detectChanges();
    expect(root.querySelector('button')).toBe(button);
    expect(button.getAttribute('aria-busy')).toBe('true');
    expect(button.disabled).toBe(true);
    expect(root.querySelector('[role="status"]')?.textContent).toContain('Aceitando');
    await settle();
  });

  it('without a secret, or with something else in its place, it asks nothing of the server', async () => {
    const root = await open('/tv/convite#<script>');
    expect(root.textContent).toContain('não vale mais');
    expect(root.querySelector('button')).toBeNull();
    expect(url()).toBe(SHARE_JOIN_PATH);
    expect(kept()).toBeNull();
    expect(sent).toEqual([]);
  });
});

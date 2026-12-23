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
import { SHARE_JOIN_PATH, SHARE_SECRET_KEY, ShareJoinPage } from './share-join.page';

@Component({ template: '' })
class Blank {}

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
const OTHER = 'ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-zyxwv';

describe('ShareJoinPage', () => {
  let sent: string[];
  let outcome: unknown;
  let status: 'anonymous' | 'authenticated';
  let welcome: boolean;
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
  };

  const accept = async (root: HTMLElement): Promise<HTMLElement> => {
    root.querySelector<HTMLButtonElement>('button')!.click();
    return settle();
  };
  const url = () => TestBed.inject(Router).url;
  const stored = () => sessionStorage.getItem(SHARE_SECRET_KEY);

  beforeEach(() => {
    sent = [];
    outcome = null;
    status = 'authenticated';
    welcome = false;
    prefer.mockReset();
    sessionStorage.clear();
  });
  afterEach(() => sessionStorage.clear());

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
    expect(stored()).toBeNull();
    expect(url()).toBe('/tv');
  });

  it('keeps the secret in this tab through the sign-in, never in the address', async () => {
    status = 'anonymous';
    await open(`/tv/convite#${SECRET}`);
    expect(url()).toBe('/entrar?next=%2Ftv%2Fconvite');
    expect(stored()).toBe(SECRET);
    expect(sent).toEqual([]);
  });

  it('asks a new account for its name first', async () => {
    welcome = true;
    await open(`/tv/convite#${SECRET}`);
    expect(url()).toBe('/boas-vindas?next=%2Ftv%2Fconvite');
    expect(stored()).toBe(SECRET);
  });

  it('back from the sign-in it accepts with the kept secret', async () => {
    sessionStorage.setItem(SHARE_SECRET_KEY, SECRET);
    await accept(await open('/tv/convite'));
    expect(sent).toEqual([SECRET]);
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
  ])('explains a refusal plainly (%s)', async (problem, text, kept) => {
    outcome = problem;
    const root = await accept(await open(`/tv/convite#${SECRET}`));
    expect(root.textContent).toContain(text);
    expect(stored()).toBe(kept);
    expect(url()).toBe(SHARE_JOIN_PATH);
  });

  it('without a secret, or with something else in its place, it asks nothing of the server', async () => {
    const root = await open('/tv/convite#<script>');
    expect(root.textContent).toContain('não vale mais');
    expect(root.querySelector('button')).toBeNull();
    expect(url()).toBe(SHARE_JOIN_PATH);
    expect(stored()).toBeNull();
    expect(sent).toEqual([]);
  });
});

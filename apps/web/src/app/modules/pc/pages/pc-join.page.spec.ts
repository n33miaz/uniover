import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { routes } from '../../../app.routes';
import { ApiProblem, networkProblem } from '../../../core/auth/api-problem';
import { AuthService } from '../../../core/auth/auth.service';
import { UnsavedWork } from '../../../core/pwa/unsaved-work';
import { SessionState } from '../../../core/session/session-state';
import { PcShareApi } from '../data/pc-share-api';
import { PC_JOIN_PATH, PcShareLinkInHand, readPcLink } from '../data/pc-share-link';
import { PcSharing } from '../data/pc-sharing';
import { PcJoinPage } from './pc-join.page';

@Component({ template: '' })
class Blank {}

const SECRET = 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_abcde';
const PC = { pcId: 'p1', name: 'Mesa', scopes: ['control', 'power'] };

function encode(about: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(about));
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
const ABOUT = encode({ pc: 'Computador da Sálvia', owner: 'Alice', scopes: ['control', 'power'] });

describe('PcJoinPage', () => {
  const accept = vi.fn();
  const accepted = vi.fn();
  let status: 'anonymous' | 'authenticated';
  let welcome: boolean;
  let signIn: string;
  let harness: RouterTestingHarness;

  const settle = async (): Promise<HTMLElement> => {
    for (let round = 0; round < 3; round++) {
      await new Promise((resolve) => setTimeout(resolve));
      await harness.fixture.whenStable();
    }
    harness.detectChanges();
    return harness.fixture.nativeElement as HTMLElement;
  };
  const open = async (url: string) => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: 'pc/convite', component: PcJoinPage },
          { path: '**', component: Blank },
        ]),
        { provide: PcShareApi, useValue: { accept } },
        { provide: PcSharing, useValue: { accepted } },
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
              loginUrlTree: tree(signIn),
              welcomeUrlTree: tree('/boas-vindas'),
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
  const press = (root: HTMLElement) => {
    root.querySelector<HTMLButtonElement>('button')!.click();
    return settle();
  };
  const url = () => TestBed.inject(Router).url;
  const kept = () => TestBed.inject(PcShareLinkInHand).read()?.secret ?? null;

  beforeEach(() => {
    accept.mockReset().mockResolvedValue(PC);
    accepted.mockReset().mockResolvedValue(undefined);
    status = 'authenticated';
    welcome = false;
    signIn = '/entrar';
  });
  // No path through the page leaves the secret in the storage of the browser.
  afterEach(() => {
    expect(JSON.stringify([{ ...sessionStorage }, { ...localStorage }])).not.toContain(SECRET);
  });

  it('has its route before the shell and with no guard to see the secret', async () => {
    const index = routes.findIndex((route) => route.path === 'pc/convite');
    expect(index).toBeGreaterThanOrEqual(0);
    expect(index).toBeLessThan(routes.findIndex((route) => route.children));
    expect(routes[index].canMatch).toBeUndefined();
    expect(await routes[index].loadComponent!()).toBe(PcJoinPage);
  });

  it('says whose computer it is and what it allows, and only accepts with the tap', async () => {
    const root = await open(`/pc/convite#${SECRET}.${ABOUT}`);
    expect(url()).toBe(PC_JOIN_PATH);
    expect(root.textContent).toContain('Alice compartilhou Computador da Sálvia com você.');
    expect([...root.querySelectorAll('li')].map((item) => item.textContent?.trim())).toEqual([
      'Usar o mouse, o teclado e a mídia',
      'Desligar e reiniciar',
    ]);
    expect(accept).not.toHaveBeenCalled();
    await press(root);
    expect(accept).toHaveBeenCalledExactlyOnceWith(SECRET);
    expect(accepted).toHaveBeenCalledWith(PC, 'Alice');
    expect([url(), kept()]).toEqual(['/pc', null]);
  });

  it('waits in the shape of what it will ask', async () => {
    await open(`${PC_JOIN_PATH}#${SECRET}.${ABOUT}`);
    const page = harness.routeDebugElement!.componentInstance as {
      state: { set(value: string): void };
    };
    page.state.set('opening');
    harness.detectChanges();
    const list = harness.fixture.nativeElement.querySelector('.bone.list') as HTMLElement;
    // Control and power: one line for each.
    expect(list.style.getPropertyValue('--rows')).toBe('2');
  });

  it('still accepts a link that does not say whose it is', async () => {
    const root = await open(`/pc/convite#${SECRET}`);
    expect(root.textContent).toContain('Alguém compartilhou um PC com você.');
    await press(root);
    expect(accept).toHaveBeenCalledWith(SECRET);
  });

  it('keeps the link in memory through the sign-in, and nothing reloads the page meanwhile', async () => {
    status = 'anonymous';
    await open(`/pc/convite#${SECRET}`);
    expect(url()).toBe('/entrar?next=%2Fpc%2Fconvite');
    expect(TestBed.inject(UnsavedWork).reasons()).toEqual(['secret']);
    status = 'authenticated';
    await TestBed.inject(Router).navigateByUrl('/pc/convite');
    await press(await settle());
    expect(accept).toHaveBeenCalledWith(SECRET);
  });

  it('asks a new account for its name first, and lets go of the link anywhere else', async () => {
    welcome = true;
    await open(`/pc/convite#${SECRET}`);
    expect(url()).toBe('/boas-vindas?next=%2Fpc%2Fconvite');
    expect(kept()).toBe(SECRET);
    await TestBed.inject(Router).navigateByUrl('/compras');
    expect(kept()).toBeNull();
  });

  it('after a page reload it asks to open the link again', async () => {
    const root = await open('/pc/convite');
    expect(root.textContent).toContain('Abra o link de novo');
    expect(root.querySelector('button')).toBeNull();
  });

  it('asks nothing of the server for something that is not a link', async () => {
    const root = await open('/pc/convite#curto');
    expect(root.textContent).toContain('não vale mais');
    expect(root.querySelector('button')).toBeNull();
    expect(accept).not.toHaveBeenCalled();
  });

  it.each([
    [new ApiProblem(410, 'pc-share-link-invalid', 'x'), 'não vale mais', null],
    [new ApiProblem(404, 'not-found', 'x'), 'não vale mais', null],
    [new ApiProblem(403, 'forbidden', 'x'), 'ainda não usa o PC', null],
    [new ApiProblem(403, 'usage-time', 'x'), 'acabou por agora', SECRET],
    [networkProblem(), 'Sem sinal', SECRET],
    [new ApiProblem(429, 'rate-limited', 'x'), 'Não deu certo', SECRET],
  ])('explains a refusal plainly (%s)', async (problem, text, left) => {
    accept.mockRejectedValue(problem);
    const root = await press(await open(`/pc/convite#${SECRET}`));
    expect(root.textContent).toContain(text);
    expect(kept()).toBe(left);
  });
});

describe('readPcLink', () => {
  it('cuts long names and ignores what it cannot read, but keeps the secret', () => {
    const long = encode({ pc: 'a\n'.repeat(50), owner: 'b'.repeat(99), scopes: ['files'] });
    expect(readPcLink(`${SECRET}.${long}`, 10)).toEqual({
      secret: SECRET,
      about: { pc: 'a a a a a ', owner: 'b'.repeat(10), scopes: ['control'] },
    });
    for (const about of ['####', 'e30', encode({ pc: 'x', owner: ' ' }), encode(null)]) {
      const link = readPcLink(`${SECRET}.${about}`, 10);
      expect(link?.about ?? null).toBeNull();
    }
    expect(readPcLink(`${SECRET}.e30`, 10)?.secret).toBe(SECRET);
    expect(readPcLink('<script>', 10)).toBeNull();
  });
});

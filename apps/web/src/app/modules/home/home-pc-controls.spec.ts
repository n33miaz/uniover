import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { PcAvailability, PcStatus, PcSummary } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { HomeStatus, HomeStatusPort } from '../../core/status/home-status.port';
import { HomePcCard } from './home-pc-card';
import { HomePcControls } from './home-pc-controls';

const ALL = ['pc.screen.v1', 'pc.files.v1'];

describe('HomePcControls', () => {
  const home = signal<HomeStatus>({} as HomeStatus);
  const status = signal<PcStatus | null>(null);
  const online = signal(true);
  const refresh = vi.fn();

  const pc = (over: Partial<PcStatus> = {}) =>
    status.set({
      available: true,
      online: true,
      apps: [],
      volume: null,
      capabilities: ALL,
      agentId: 'a',
      name: 'Escritório',
      pcs: [{ id: 'a', name: 'Escritório', online: true, current: true }],
      ...over,
    });
  const signIn = (role: 'owner' | 'guest', permissions: string[]) =>
    TestBed.inject(SessionState).setUser({
      id: 'conta',
      email: 'pessoa@exemplo.com',
      displayName: 'Pessoa',
      role,
      permissions,
    });

  beforeEach(() => {
    localStorage.clear();
    refresh.mockClear();
    online.set(true);
    home.set({
      userName: null,
      agent: 'online',
      watcher: 'unknown',
      serviceDown: false,
      agentLinked: true,
      pcs: { online: 1, total: 1 },
    });
    pc();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HomeStatusPort, useValue: { status: home, loading: signal(false) } },
        { provide: PcAvailability, useValue: { status, refresh } },
        { provide: ConnectivityService, useValue: { online } },
      ],
    });
    TestBed.inject(SessionState).setToken('token', 900);
    signIn('owner', ['module:pc', 'pc:screen', 'pc:files']);
  });
  afterEach(() => localStorage.clear());

  async function render() {
    const fixture = TestBed.createComponent(HomePcControls);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    return {
      el,
      fixture,
      links: () =>
        Array.from(el.querySelectorAll('a')).map((a) => [
          a.querySelector('.name')?.textContent?.trim(),
          a.getAttribute('href'),
        ]),
    };
  }
  const MOUSE = ['Mouse', '/pc/mouse'];
  const KEYBOARD = ['Teclado', '/pc/teclado'];
  const SCREEN = ['Tela', '/pc/tela'];
  const FILES = ['Arquivos', '/pc/arquivos'];
  const POWER = ['Energia', '/pc/energia'];

  it('opens straight at each page of a PC that is on, and asks the server for nothing', async () => {
    const { links } = await render();
    expect(links()).toEqual([MOUSE, KEYBOARD, SCREEN, FILES, POWER]);
    expect(refresh).not.toHaveBeenCalled();
  });

  it('leaves out what the PC does not declare', async () => {
    pc({ capabilities: [] });
    expect((await render()).links()).toEqual([MOUSE, KEYBOARD, POWER]);
  });

  it('leaves out what the account may not use', async () => {
    signIn('guest', ['module:pc']);
    expect((await render()).links()).toEqual([MOUSE, KEYBOARD, POWER]);
  });

  it.each<[string, readonly string[] | undefined, unknown[]]>([
    ['only the control', ['control'], [MOUSE, KEYBOARD]],
    ['the screen', ['control', 'screen'], [MOUSE, KEYBOARD, SCREEN]],
    ['the power', ['control', 'power'], [MOUSE, KEYBOARD, POWER]],
    ['nobody knows what', undefined, [MOUSE, KEYBOARD]],
  ])('a PC of somebody else, shared with %s', async (_, scopes, expected) => {
    const shared: PcSummary = {
      id: 'a',
      name: 'Visita',
      online: true,
      current: true,
      shared: true,
    };
    pc({ pcs: [scopes ? { ...shared, scopes } : shared] });
    expect((await render()).links()).toEqual(expected);
  });

  const off = (...others: PcSummary[]) =>
    pc({
      online: false,
      capabilities: [],
      pcs: [{ id: 'a', name: 'Escritório', online: false, current: true }, ...others],
    });
  const helper: PcSummary = { id: 'b', name: 'Notebook', online: true, current: false };

  it('a PC that is off has no shortcut, and nothing to turn it on without another PC', async () => {
    off();
    const { el, links } = await render();
    expect(links()).toEqual([]);
    expect(el.textContent).toContain('O PC está sem conexão.');
  });

  it('a PC that is off leads to where another PC turns it on', async () => {
    off(helper);
    const { el, links } = await render();
    expect(links()).toEqual([['Ver Como Ligar', '/pc']]);
    expect(el.textContent).toContain('Notebook está conectado');
  });

  it.each<[string, () => void]>([
    ['to a guest', () => signIn('guest', ['module:pc'])],
    ['through a PC of somebody else', () => off({ ...helper, shared: true })],
    ['through a PC that is off', () => off({ ...helper, online: false })],
  ])('turning on is not offered %s', async (_, change) => {
    off(helper);
    change();
    expect((await render()).links()).toEqual([]);
  });

  it('before the answer it only keeps the place', async () => {
    status.set(null);
    const { el, links } = await render();
    expect(links()).toEqual([]);
    expect(el.querySelectorAll('.ui-skeleton').length).toBeGreaterThan(0);
  });

  it('says that the PC could not be read, and reads it again on request', async () => {
    status.set(null);
    refresh.mockResolvedValue(false);
    const { el, fixture, links } = await render();
    await TestBed.inject(HomePcCard).refresh();
    await fixture.whenStable();
    expect(el.querySelector('.ui-skeleton')).toBeNull();
    expect(el.textContent).toContain('Sem conexão com o servidor.');
    const retry = el.querySelector('button')!;
    expect(retry.textContent?.trim()).toBe('Tentar de Novo');
    refresh.mockClear();
    refresh.mockImplementation(() => {
      pc();
      return Promise.resolve(true);
    });
    retry.click();
    await fixture.whenStable();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(links()).toContainEqual(MOUSE);
  });

  it('without the service, or without a network, it does not go on saying what it knew', async () => {
    home.update((now) => ({ ...now, serviceDown: true }));
    const { el, fixture, links } = await render();
    expect(links()).toEqual([]);
    expect(el.textContent).toContain('Sem conexão com o servidor.');
    home.update((now) => ({ ...now, serviceDown: false }));
    online.set(false);
    await fixture.whenStable();
    expect(links()).toEqual([]);
    expect(el.textContent).toContain('Este aparelho está sem internet.');
  });
});

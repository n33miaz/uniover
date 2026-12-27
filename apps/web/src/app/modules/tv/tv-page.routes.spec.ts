import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { collectShellData } from '../../core/layout/route-data';
import { SessionState } from '../../core/session/session-state';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { FakeTvStore, createFakeTvStore } from './tv-test-kit';
import { TV_ROUTES } from './tv.routes';

describe('TV_ROUTES', () => {
  let store: FakeTvStore;

  beforeEach(() => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'tv', children: TV_ROUTES }]),
        { provide: TvStore, useValue: store },
      ],
    });
  });

  const open = async (url: string) => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness;
  };
  const root = (harness: RouterTestingHarness) => harness.routeNativeElement as HTMLElement;

  it('/tv renders the TV page with the control and no panel open', async () => {
    const harness = await open('/tv');
    expect(root(harness).matches('app-tv-page')).toBe(true);
    expect(root(harness).querySelector('app-tv-control')).not.toBeNull();
    expect(root(harness).querySelector('app-tv-panel')).toBeNull();
  });

  it('/tv/apps goes to the control and opens the Apps panel, taking the parameter off the address', async () => {
    const harness = await open('/tv/apps');
    expect(root(harness).matches('app-tv-page')).toBe(true);
    expect(root(harness).querySelector('app-tv-panel app-tv-apps-modal')).not.toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('/tv/teclado goes to the control and opens the Keyboard panel', async () => {
    const harness = await open('/tv/teclado');
    expect(root(harness).querySelector('app-tv-keyboard')).not.toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('/tv/teclado marks the Teclado key as open, as a tap on it would', async () => {
    const harness = await open('/tv/teclado');
    const key = root(harness).querySelector('app-tv-bottom-keys button[aria-label="Teclado"]');
    expect(key?.getAttribute('aria-expanded')).toBe('true');
    expect(key?.classList.contains('open')).toBe(true);
  });

  it('an unknown panel name opens nothing', async () => {
    const harness = await open('/tv?painel=outro');
    expect(root(harness).querySelector('app-tv-panel')).toBeNull();
  });

  it('declares no tabs, so the shell draws no bottom bar, and takes over the header from the shell', async () => {
    await open('/tv');
    const data = collectShellData(TestBed.inject(Router).routerState.snapshot.root);
    expect(data.tabs ?? []).toEqual([]);
    // O título vazio vence o "TV" do módulo na casca: o cabeçalho é o da própria tela.
    expect(data.title).toBe('');
  });

  it('starts the store once, even after the redirect', async () => {
    await open('/tv/apps');
    expect(store.start).toHaveBeenCalledTimes(1);
    expect(store.stop).not.toHaveBeenCalled();
  });
});

describe('TV_ROUTES by permission', () => {
  let store: FakeTvStore;

  const open = async (url: string, ...permissions: string[]) => {
    store = createFakeTvStore();
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: 'tv', children: TV_ROUTES }]),
        { provide: TvStore, useValue: store },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@b.c',
      displayName: 'Alice',
      role: 'guest',
      permissions,
    });
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);
    harness.detectChanges();
    await harness.fixture.whenStable();
    harness.detectChanges();
    return harness.routeNativeElement as HTMLElement;
  };

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    TestBed.inject(TvPrefs).reset();
    localStorage.clear();
  });

  it('the old Apps address opens nothing for who has no way to use it, and still leaves the address clean', async () => {
    const root = await open('/tv/apps', 'module:tv', 'tv:power');
    expect(root.querySelector('app-tv-panel')).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('the old Apps address opens nothing for who only controls: the cleaning lives in the menu', async () => {
    const root = await open('/tv/apps', 'module:tv', 'tv:control');
    expect(root.querySelector('app-tv-panel')).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('the old Apps address opens it for who can open apps', async () => {
    const root = await open('/tv/apps', 'module:tv', 'tv:launch');
    expect(root.querySelector('app-tv-panel app-tv-apps-modal')).not.toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('the old keyboard address opens nothing for who cannot control', async () => {
    const root = await open('/tv/teclado', 'module:tv', 'tv:launch');
    expect(root.querySelector('app-tv-panel, app-tv-keyboard')).toBeNull();
    expect(TestBed.inject(Router).url).toBe('/tv');
  });

  it('the old keyboard address opens the keyboard for who can control', async () => {
    const root = await open('/tv/teclado', 'module:tv', 'tv:control');
    expect(root.querySelector('app-tv-keyboard')).not.toBeNull();
  });
});

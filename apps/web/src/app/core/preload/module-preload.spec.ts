import { HttpClient, provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Component, DestroyRef, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { ConnectivityService } from '../connectivity/connectivity.service';
import { ModulePrefs } from '../modules/module-prefs';
import { ModuleRegistry } from '../modules/module-registry';
import { SessionState } from '../session/session-state';
import type { ModuleChunks } from './module-chunks';
import { MODULE_PRELOAD_CONFIG, ModulePreload, PRELOAD_CHUNKS } from './module-preload';
import { pendingRequestsInterceptor } from './pending-requests';

@Component({ template: '' })
class Screen {}

const AREAS = ['', 'tv', 'treino', 'compras', 'ajustes'];
const PATHS: Record<string, string> = { tv: '/tv', training: '/treino', shopping: '/compras' };

describe('ModulePreload', () => {
  let started: string[];
  /** The files asked for and not here yet: a test lets them arrive one by one. */
  let arriving: (() => void)[];
  let held: boolean;
  let fail: string | null;
  let connection: { effectiveType?: string; saveData?: boolean } | undefined;
  const permissions = signal<readonly string[] | null>(null);
  const role = signal<'owner' | 'guest'>('owner');
  const serverState = signal<'ok' | 'offline'>('ok');

  beforeEach(() => {
    localStorage.clear();
    started = [];
    arriving = [];
    held = false;
    fail = null;
    connection = { effectiveType: '4g' };
    permissions.set(null);
    role.set('owner');
    serverState.set('ok');
    Object.defineProperty(navigator, 'connection', { configurable: true, get: () => connection });
    const load = (name: string) => () => {
      started.push(name);
      if (fail === name) return Promise.reject(new Error('gone'));
      return held ? new Promise<void>((resolve) => arriving.push(resolve)) : Promise.resolve();
    };
    const chunks: ModuleChunks = Object.fromEntries(
      AREAS.map((area) => [area, { routes: load(`${area}:routes`), page: load(`${area}:page`) }]),
    );
    TestBed.configureTestingModule({
      providers: [
        provideRouter([{ path: '**', component: Screen }]),
        provideHttpClient(withInterceptors([pendingRequestsInterceptor])),
        provideHttpClientTesting(),
        { provide: PRELOAD_CHUNKS, useValue: chunks },
        {
          provide: MODULE_PRELOAD_CONFIG,
          useValue: { slowConnections: ['2g', '3g'], idleFallbackMs: 0 },
        },
        {
          provide: SessionState,
          useValue: {
            isAuthenticated: () => true,
            accountId: () => 'a1',
            role,
            knownPermissions: permissions,
          },
        },
        { provide: ConnectivityService, useValue: { serverState } },
        {
          provide: ModulePrefs,
          useValue: { visible: () => Object.keys(PATHS).map((id) => ({ definition: { id } })) },
        },
        {
          provide: ModuleRegistry,
          useValue: { path: ({ id }: { id: string }) => PATHS[id] ?? null },
        },
      ],
    });
  });
  afterEach(() => {
    localStorage.clear();
    Reflect.deleteProperty(navigator, 'connection');
  });

  function follow(): HTMLElement {
    const host = document.createElement('div');
    TestBed.inject(ModulePreload).follow(host, TestBed.inject(DestroyRef));
    return host;
  }
  const open = (address: string) => TestBed.inject(Router).navigateByUrl(address);
  /** Lets every pause of the queue pass: they are all of zero length here. */
  async function rest(): Promise<void> {
    for (let turn = 0; turn < 30; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
  }
  const areas = () => [...new Set(started.map((name) => name.split(':')[0]))];

  it('loads nothing before the first screen has every answer', async () => {
    follow();
    const http = TestBed.inject(HttpClient);
    http.get('/api/a').subscribe();
    http.get('/api/b').subscribe({ error: () => undefined });
    await open('/');
    const server = TestBed.inject(HttpTestingController);
    server.expectOne('/api/a').flush({});
    await rest();
    expect(started).toEqual([]);
    server.expectOne('/api/b').flush(null, { status: 503, statusText: 'x' });
    await rest();
    expect(areas()).toEqual(AREAS);
  });

  it('loads one area at a time', async () => {
    held = true;
    follow();
    await open('/');
    await rest();
    expect(started).toEqual([':routes', ':page']);
    arriving.splice(0).forEach((arrive) => arrive());
    await rest();
    expect(started.slice(2)).toEqual(['tv:routes', 'tv:page']);
  });

  it('starts with the areas used last, on another visit too', async () => {
    connection = { saveData: true };
    follow();
    await open('/treino');
    await open('/compras/lista');
    connection = { effectiveType: '4g' };
    await open('/');
    await rest();
    expect(areas()).toEqual(['', 'compras', 'treino', 'tv', 'ajustes']);
  });

  it.each([
    { saveData: true, effectiveType: '4g' },
    { effectiveType: '3g' },
    { effectiveType: '2g' },
  ])('loads nothing ahead with %o', async (current) => {
    connection = current;
    follow();
    await open('/');
    await rest();
    expect(started).toEqual([]);
  });

  it('loads nothing ahead when nothing says how the network is and no service worker keeps the files', async () => {
    connection = undefined;
    follow();
    await open('/');
    await rest();
    expect(started).toEqual([]);
  });

  it('loads only what the account can open', async () => {
    role.set('guest');
    permissions.set(['module:training']);
    follow();
    await open('/');
    await rest();
    expect(areas()).toEqual(['', 'treino', 'ajustes']);
  });

  it('stops at a file that does not come and tries again at the next screen', async () => {
    fail = 'tv:page';
    follow();
    await open('/');
    await rest();
    expect(areas()).toEqual(['', 'tv']);
    fail = null;
    await open('/ajustes');
    await rest();
    expect(areas()).toEqual(['', 'tv', 'treino', 'compras', 'ajustes']);
  });

  it('starts the routes and the screen together when the finger touches a link', () => {
    connection = { effectiveType: '3g' };
    held = true;
    const host = follow();
    host.innerHTML = '<a href="/tv"><span></span></a><a href="https://x.test/">x</a><b></b>';
    const down = (selector: string) =>
      host.querySelector(selector)!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    down('b');
    down('a[href^=https]');
    expect(started).toEqual([]);
    down('span');
    expect(started).toEqual(['tv:routes', 'tv:page']);
  });

  it('does not answer a touch with a download when data saving is on', () => {
    connection = { saveData: true };
    const host = follow();
    host.innerHTML = '<a href="/tv"></a>';
    host.firstElementChild!.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    expect(started).toEqual([]);
  });
});

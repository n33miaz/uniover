import {
  HttpBackend,
  type HttpRequest,
  HttpResponse,
  provideHttpClient,
} from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { Subject, of } from 'rxjs';
import { ConnectivityService } from '../../core/connectivity/connectivity.service';
import { SessionState } from '../../core/session/session-state';
import { StreamService } from '../../core/sse/stream.service';
import { PC_BACK_POLL_MS } from './data/tv-pc-open';
import { tvSelectedStorageKey } from './data/tv-selection';
import { createFakeTvPlugin, type FakeTvPlugin } from './data/transport/fake-tv-plugin';
import { phoneTvsStorageKey } from './data/transport/phone-tvs';
import { TvPage } from './tv-page';
import { HOT, makeTv } from './tv-test-kit';

const dto = (id: string, more: object = {}) => ({
  ...makeTv(id, { name: id }),
  isOwner: true,
  link: { version: 1, state: 'ready' },
  ...more,
});
const LOST = { appOnly: true, agentSlug: null, online: false, link: null, capabilities: [] };

/** The page over the real store: what the person sees while the PC goes from one TV to another. */
describe('TvPage, a TV through its PC', () => {
  let items: object[];
  let answer: object;
  /** What changes in the API when it is asked. */
  let onOpen: () => void;
  let state: object;
  let opened: string[];
  let streams: string[];
  /** The TVs asked to turn on, and what the PC answers. */
  let poweredOn: (string | null)[];
  let outcome: string;
  let plugin: FakeTvPlugin | null;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const handle = (request: HttpRequest<unknown>) => {
    const path = request.url.replace(/^\/api\/v1\/tv/, '');
    if (path.endsWith('/open')) {
      opened.push(path);
      onOpen();
      return of(new HttpResponse({ status: 200, body: answer }));
    }
    if (path === '/power/on') {
      poweredOn.push(request.params.get('tvId'));
      return of(new HttpResponse({ status: 200, body: { ok: true, latencyMs: 1, outcome } }));
    }
    const body =
      path === '/tvs'
        ? { items }
        : path === '/state'
          ? state
          : path === '/config'
            ? { agents: [] }
            : path === '/permission'
              ? { items: [] }
              : path === '/shortcuts'
                ? []
                : null;
    return of(new HttpResponse({ status: 200, body }));
  };
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    for (let turn = 0; turn < 4; turn++) {
      fixture.detectChanges();
      await vi.advanceTimersByTimeAsync(0);
    }
  };
  const open = async (selected: string) => {
    localStorage.setItem(
      tvSelectedStorageKey('1'),
      JSON.stringify({ id: selected, isDefault: false }),
    );
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await settle();
  };
  /** The tab comes back, and the page reads everything again. */
  const comeBack = async () => {
    window.dispatchEvent(new Event('online'));
    await settle(PC_BACK_POLL_MS);
  };
  const text = (selector: string) =>
    root.querySelector(selector)?.textContent?.replace(/\s+/g, ' ').trim() ?? null;
  const button = (name: string) =>
    [...root.querySelectorAll('button')].find(
      (one) => (one.getAttribute('aria-label') ?? one.textContent?.trim()) === name,
    );

  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers();
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    onOpen = () => undefined;
    [opened, streams, plugin, state] = [[], [], null, HOT];
    [poweredOn, outcome] = [[], 'waking'];
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        { provide: HttpBackend, useValue: { handle } },
        {
          provide: StreamService,
          useValue: {
            open: (path: string) => {
              streams.push(path);
              return new Subject();
            },
          },
        },
        {
          provide: ConnectivityService,
          useValue: { online: signal(true), serverState: signal('ok'), quiet: () => false },
        },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@example.com',
      displayName: 'A',
      role: 'owner',
    });
  });
  afterEach(() => {
    fixture.destroy();
    plugin?.remove();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('opens it with no tap, and waits with no error while the PC starts again', async () => {
    items = [dto('Quarto'), dto('Sala', { ...LOST, away: true })];
    answer = { status: 'ok', tvId: 'Sala' };
    onOpen = () => {
      const starting = { online: false, link: { version: 1, state: 'pc_offline' } };
      items = [dto('Quarto', { ...LOST, away: true }), dto('Sala', starting)];
      const offlineSince = '2027-01-01T10:00:00Z';
      state = { ...HOT, agentOnline: false, connection: 'disconnected', offlineSince };
    };
    await open('Sala');
    await settle(PC_BACK_POLL_MS);
    expect(text('app-tv-pc-search')).toBe('Procurando esta TV pelo PC…');
    // What was above the line before the answer is still there.
    expect(text('h2')).toBe('PC em outra TV');
    expect(root.querySelector('app-tv-control')).toBeNull();
    expect(root.querySelector('.tv-notice.shown')).toBeNull();
    // Now that a PC has it, the server tells how it is.
    expect(streams.at(-1)).toContain('Sala');

    items = [dto('Quarto', { ...LOST, away: true }), dto('Sala')];
    state = HOT;
    await settle(PC_BACK_POLL_MS);
    expect(root.querySelector('app-tv-pc-search')).toBeNull();
    expect(root.querySelector('app-tv-control')).not.toBeNull();
    expect(root.querySelector('.tv-notice.shown')).toBeNull();
    expect(opened).toEqual(['/tvs/Sala/open']);
  });

  it('only says that the PC went to another TV, and brings it back when the person asks', async () => {
    items = [dto('Sala'), dto('Quarto', { ...LOST, away: true })];
    answer = { status: 'not_found', tvId: null, pc: 'Notebook', inUseTv: null };
    await open('Sala');
    expect(root.querySelector('app-tv-control')).not.toBeNull();

    items = [dto('Sala', { ...LOST, away: true }), dto('Quarto')];
    for (let turn = 0; turn < 3; turn++) await comeBack();
    expect(text('app-tv-pc-search p')).toBe('O PC desta TV está em outra TV agora.');
    expect(opened).toEqual([]);

    button('Trazer o PC')!.click();
    await settle();
    for (let turn = 0; turn < 3; turn++) await comeBack();
    expect(opened).toEqual(['/tvs/Sala/open']);
    expect(text('app-tv-pc-search p')).toContain('O PC Notebook não encontrou esta TV agora.');
  });

  it('tells who is not the owner where the PC is, with only the TV to turn on', async () => {
    items = [dto('Sala', { ...LOST, away: true, isOwner: false }), dto('Quarto')];
    await open('Sala');
    expect(text('h2')).toBe('PC em outra TV');
    expect(text('section p')).toBe('O PC desta TV está em outra TV agora.');
    expect(root.querySelector('app-tv-pc-search')).toBeNull();
    expect(root.querySelectorAll('section button, section a')).toHaveLength(1);
    expect(button('Ligar a TV')).toBeDefined();
    expect(opened).toEqual([]);
  });

  it('turns on a TV whose PC is on another one, spinning until the PC tells', async () => {
    items = [dto('Sala', { ...LOST, away: true, kind: 'samsung' }), dto('Quarto')];
    answer = { status: 'not_found', tvId: null, pc: 'Notebook', inUseTv: null };
    await open('Sala');
    expect(poweredOn).toEqual([]);

    button('Ligar a TV')!.click();
    await settle();
    expect(poweredOn).toEqual(['Sala']);
    const waiting = button('Ligando a TV')!;
    expect(waiting.querySelector('.ui-spinner')).not.toBeNull();
    expect(waiting.getAttribute('aria-disabled')).toBe('true');
    waiting.click();
    await settle();
    expect(poweredOn).toEqual(['Sala']);

    outcome = 'already_on';
    await settle(30_000);
    expect(poweredOn).toEqual(['Sala', 'Sala']);
    expect(text('section.empty')).toContain('TV ligada');
    expect(button('Ligando a TV')).toBeUndefined();
  });

  it('offers nothing to turn on to who may only see the TV', async () => {
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: 'a@example.com',
      displayName: 'A',
      role: 'guest',
      permissions: ['module:tv'],
    });
    items = [dto('Sala', { ...LOST, away: true, isOwner: false }), dto('Quarto')];
    await open('Sala');
    expect(text('h2')).toBe('PC em outra TV');
    expect(root.querySelector('section button')).toBeNull();
  });

  it('sends nothing from a phone that reaches the TV', async () => {
    plugin = createFakeTvPlugin();
    plugin.has('n1', 'Sala');
    plugin.install();
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: 'Sala' }));
    items = [dto('Sala', { ...LOST, away: true }), dto('Quarto')];
    await open('Sala');
    await comeBack();
    expect(root.querySelector('app-tv-control')).not.toBeNull();
    expect(opened).toEqual([]);
  });

  it('shows the TV of the phone by the PC that has it, under the name of the phone', async () => {
    items = [dto('Samsung'), dto('Sala', { ...LOST, sameAs: 'Samsung' })];
    await open('Sala');
    expect(text('h1')).toBe('Sala');
    expect(root.querySelector('h1 .chevron')).toBeNull();
    expect(root.querySelector('app-tv-control')).not.toBeNull();
    expect(opened).toEqual([]);
  });
});

import {
  HttpBackend,
  HttpErrorResponse,
  type HttpRequest,
  HttpResponse,
  provideHttpClient,
} from '@angular/common/http';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { NEVER, Subject, of, throwError } from 'rxjs';
import {
  ConnectivityService,
  type ServerState,
} from '../../core/connectivity/connectivity.service';
import { SessionState } from '../../core/session/session-state';
import { type StreamEvent, StreamService } from '../../core/sse/stream.service';
import {
  type FakeTvPlugin,
  createFakeTvPlugin,
  nativeError,
} from './data/transport/fake-tv-plugin';
import { phoneTvsStorageKey } from './data/transport/phone-tvs';
import { TvPage } from './tv-page';
import { makeShortcut } from './tv-test-kit';

const HOT = { power: 'on', volume: 22, connection: 'hot', agentOnline: true };
const TV_AWAY = { ...HOT, power: 'unknown', volume: null, connection: 'disconnected' };
const PC_OFF = { ...TV_AWAY, agentOnline: false, offlineSince: '2026-10-19T14:02:00Z' };
const SILENT = {
  reachable: false,
  needsPairing: false,
  needsPermission: false,
  power: 'unknown',
  app: null,
  volume: null,
};
const NO_PC_NOW = new HttpErrorResponse({
  status: 503,
  error: { type: 'https://uniover.app/problems/agent-offline', status: 503 },
});
const CASA = {
  id: 'casa',
  name: 'Casa',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: false,
  link: 'pc_offline',
  capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
};
const QUARTO = { ...CASA, id: 'quarto', name: 'Quarto', isDefault: false };
const ANY_PC = /computador|\bPC\b/i;

/** The real page over the real store: only the server, the stream and the app of the phone are fake. */
describe('TvPage: who controls the TV', () => {
  const online = signal(true);
  const serverState = signal<ServerState>('ok');
  let plugin: FakeTvPlugin | null = null;
  let events: Subject<StreamEvent>;
  let routes: Record<string, unknown>;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const settle = async () => {
    for (let turn = 0; turn < 6; turn++) {
      await vi.advanceTimersByTimeAsync(0);
      fixture.detectChanges();
    }
  };
  /** The app with the TV of the account paired on this phone (`null`: only of the phone). */
  const phone = (link: string | null = 'casa', features?: readonly string[]) => {
    plugin = createFakeTvPlugin(features);
    plugin.has('n1');
    plugin.wake.mockRejectedValue(nativeError('unreachable'));
    plugin.install();
    localStorage.setItem(phoneTvsStorageKey('1'), JSON.stringify({ n1: link }));
    return plugin;
  };
  const open = async () => {
    const handle = (request: HttpRequest<unknown>) => {
      const key = `${request.method} ${request.url.replace(/^\/api\/v1\/tv/, '')}`;
      const answer = routes[key] ?? null;
      if (answer === NEVER) return NEVER;
      if (answer instanceof HttpErrorResponse) return throwError(() => answer);
      return of(new HttpResponse({ status: 200, body: answer }));
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        { provide: HttpBackend, useValue: { handle } },
        { provide: StreamService, useValue: { open: () => events.asObservable() } },
        { provide: ConnectivityService, useValue: { online, serverState, quiet: () => false } },
      ],
    });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role: 'owner',
    });
    fixture = TestBed.createComponent(TvPage);
    root = fixture.nativeElement;
    await settle();
  };
  const find = (selector: string) => root.querySelector<HTMLElement>(selector);
  const label = () => find('.tv-notice.shown .label')?.textContent?.trim();
  const tap = async (selector: string) => {
    find(selector)!.click();
    await settle();
  };
  /** All the page says, to the eyes and to a screen reader, with the panel of the status open. */
  const everything = async () => {
    if (!find('app-status-indicator .panel')) await tap('app-status-indicator .trigger');
    const names = [...root.querySelectorAll('[aria-label], [title]')].map(
      (item) => `${item.getAttribute('aria-label')} ${item.getAttribute('title')}`,
    );
    return [root.textContent, ...names].join(' ').replace(/\s+/g, ' ');
  };

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    online.set(true);
    serverState.set('ok');
    events = new Subject();
    routes = {
      'GET /tvs': { items: [CASA] },
      'GET /state': PC_OFF,
      'GET /shortcuts': [],
      'GET /permission': { items: [] },
      'GET /power/schedule': { active: null, last: null },
    };
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    });
  });

  afterEach(() => {
    fixture.destroy();
    plugin?.remove();
    plugin = null;
    vi.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
  });

  describe('the phone, with a TV that does not answer it', () => {
    const WAYS: readonly (readonly [string, () => void])[] = [
      ['the PC off since a known time', () => phone()],
      [
        'the PC off, with no detail',
        () => {
          phone();
          routes['GET /state'] = NO_PC_NOW;
        },
      ],
      [
        'the PC on, without the TV',
        () => {
          phone();
          routes['GET /state'] = TV_AWAY;
          routes['GET /tvs'] = { items: [{ ...CASA, online: true, link: 'tv_unresponsive' }] };
        },
      ],
      [
        'no PC chosen',
        () => {
          phone();
          routes['GET /state'] = routes['POST /wake'] = new HttpErrorResponse({
            status: 503,
            error: { type: 'https://uniover.app/problems/agent-not-configured', status: 503 },
          });
        },
      ],
      [
        'a TV without a PC',
        () => {
          phone();
          routes['GET /tvs'] = {
            items: [{ ...CASA, agentSlug: null, appOnly: true, link: null }],
          };
        },
      ],
      [
        'silence the app takes for off',
        () => {
          phone().wake.mockResolvedValue({ ...SILENT, power: 'off', mode: 'off' });
        },
      ],
    ];
    const READ: readonly (readonly [string, object])[] = [
      ['off, by the TV itself', { ...SILENT, reachable: true, power: 'off' }],
      ['in standby', { ...SILENT, power: 'off', mode: 'standby' }],
    ];

    it.each(WAYS)('says only that the TV does not answer (%s)', async (_, given) => {
      given();
      await open();
      expect(label()).toBe('TV sem Resposta');
      expect(find('.tv-notice.shown')?.textContent).toContain('Ligue a TV e use o mesmo Wi-Fi.');
      expect(find('app-status-indicator .trigger')?.getAttribute('aria-label')).toBe(
        'Estado do controle: Sem Resposta',
      );
      const said = await everything();
      expect(said).not.toMatch(/desligada/i);
      expect(said).not.toMatch(ANY_PC);
    });

    it.each(READ)('says that the TV is off when its power was read as %s', async (_, status) => {
      phone().wake.mockResolvedValue(status);
      await open();
      expect(label()).toBe('TV desligada');
      expect(find('app-status-indicator .trigger')?.getAttribute('aria-label')).toBe(
        'Estado do controle: TV desligada',
      );
      expect(await everything()).not.toMatch(ANY_PC);
    });

    it.each(WAYS)('draws nothing in the place of unknown shortcuts (%s)', async (_, given) => {
      given();
      await open();
      expect(find('app-tv-apps-unavailable')).toBeNull();
      expect(find('app-tv-shortcut-row .top')?.hidden).toBe(true);
    });

    it('keeps the known shortcuts, with the look of something off', async () => {
      phone();
      routes['GET /shortcuts'] = [makeShortcut(1), makeShortcut(2)];
      await open();
      expect(root.querySelectorAll('.shortcut:not(.add)')).toHaveLength(2);
      expect(find('app-tv-shortcut-row .top')?.hidden).toBe(false);
      expect(find('app-tv-shortcut-row .top')?.classList).toContain('tv-off');
    });

    it('turns the TV on from the status line, and every key is a new try', async () => {
      const app = phone();
      await open();
      const button = find('.tv-notice.shown .act')!;
      expect(button.textContent?.trim()).toBe('Ligar');
      app.wake.mockClear();
      button.click();
      await settle();
      expect(app.wake).toHaveBeenLastCalledWith({ id: 'n1', power: true });
      await vi.advanceTimersByTimeAsync(2_000);
      app.wake.mockClear();
      const mute = find('app-tv-control [aria-label="Mudo"]') as HTMLButtonElement;
      expect(mute.disabled).toBe(false);
      mute.click();
      await settle();
      expect(app.wake).toHaveBeenLastCalledWith({ id: 'n1', power: true });
    });

    it('offers only a new try when the app cannot turn this TV on', async () => {
      phone('casa', ['key']);
      await open();
      expect(find('.tv-notice.shown .act')?.textContent?.trim()).toBe('Tentar');
    });

    it('waits for the TV without blaming anything', async () => {
      phone().wake.mockReturnValue(new Promise(() => undefined));
      await open();
      expect(label()).toBeUndefined();
      expect(await everything()).not.toMatch(ANY_PC);
    });

    it('says how to let the app reach the TV, when the phone does not', async () => {
      phone().wake.mockRejectedValue(nativeError('permission'));
      await open();
      expect(label()).toBe('TV sem Resposta');
      expect(find('.tv-notice.shown')?.textContent).toContain('dispositivos da rede');
      expect(await everything()).not.toMatch(ANY_PC);
    });

    it('says it in the list of TVs too', async () => {
      phone();
      routes['GET /tvs'] = { items: [CASA, { ...QUARTO, link: 'ready', online: true }] };
      await open();
      await tap('button.title.switcher');
      expect(find('app-tv-switcher [aria-current="true"]')?.textContent).toContain('Sem resposta');
      expect(find('app-tv-switcher')?.textContent).not.toMatch(ANY_PC);
    });
  });

  it('with the phone in control and the TV on, a PC that is off goes unsaid', async () => {
    phone().wake.mockResolvedValue({
      reachable: true,
      needsPairing: false,
      needsPermission: false,
      power: 'on',
      app: null,
      volume: 22,
    });
    routes['GET /tvs'] = { items: [CASA, QUARTO] };
    await open();
    expect(label()).toBeUndefined();
    expect(await everything()).not.toMatch(ANY_PC);
    await tap('button.title.switcher');
    expect(find('app-tv-switcher [aria-current="true"]')?.textContent).toContain('Pronta');
  });

  it('without the network of the server, a silent TV is still only a silent TV', async () => {
    phone(null);
    online.set(false);
    serverState.set('offline');
    await open();
    expect(label()).toBe('TV sem Resposta');
    expect(await everything()).not.toMatch(ANY_PC);
  });

  describe('the computer', () => {
    it('is still the cause in a browser when it is off', async () => {
      await open();
      expect(label()).toBe('Falha ao Conectar');
      expect(await everything()).toContain('O computador que fala com a TV está desligado.');
      expect(find('app-tv-apps-unavailable')?.textContent).toContain('PC Desligado desde');
    });

    it('is still the cause in the app of a phone that did not pair the TV', async () => {
      phone('quarto');
      await open();
      expect(label()).toBe('Falha ao Conectar');
      expect(await everything()).toMatch(ANY_PC);
    });

    it('is on and tells that the TV is off: the line says it, in place of the apps nothing', async () => {
      routes['GET /state'] = { ...HOT, power: 'off', link: 'tv_off' };
      routes['GET /tvs'] = { items: [{ ...CASA, online: true, link: 'tv_off' }] };
      await open();
      expect(label()).toBe('TV desligada');
      expect(find('.tv-notice.shown .act')?.textContent?.trim()).toBe('Ligar');
      expect(find('app-tv-shortcut-row .top')?.hidden).toBe(true);
    });
  });

  it('gives the notice its own room, between the header and the remote', async () => {
    routes['GET /tvs'] = { items: [CASA, { ...QUARTO, link: 'ready', online: true }] };
    await open();
    expect(label()).toBe('Outra TV Ligada');
    const line = find('.tv-notice.shown')!;
    const after = (a: Element, b: Element) =>
      !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(line.closest('.tv')).not.toBeNull();
    expect(after(find('.head')!, line)).toBe(true);
    expect(after(line, find('app-tv-control')!)).toBe(true);
    for (let box: HTMLElement | null = line; box && !box.matches('.tv'); box = box.parentElement) {
      expect(['fixed', 'absolute']).not.toContain(getComputedStyle(box).position);
    }
  });
});

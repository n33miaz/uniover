import {
  HttpBackend,
  HttpErrorResponse,
  type HttpRequest,
  HttpResponse,
  provideHttpClient,
} from '@angular/common/http';
import { type Type, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { provideRouter } from '@angular/router';
import { NEVER, type Observable, Subject, of, throwError } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { TvPage } from '../tv-page';
import { TV_CHOICE_RIGHT } from '../../../core/tv-permission/tv-choice';
import { type PairPhase, PairSheet } from '../ui/pair-sheet';
import { PcAccessSheet } from '../ui/pc-access-sheet';
import { TvAddFlow } from '../ui/tv-add-flow';
import { type FakeTvPlugin, createFakeTvPlugin } from './transport/fake-tv-plugin';
import { PhoneTvs } from './transport/phone-tvs';
import { type AdbSheetPhase, TvAdbPermission } from './tv-adb-permission';
import type { AddFailure } from './tv-add-failure';
import type { AcceptPhase, AddScanOutcome, AddStep } from './tv-add-steps';
import { TvPhoneAccess } from './tv-phone-access';
import type { AccessPhase } from './tv-phone-access-texts';
import { TvRetry } from './tv-retry';
import { TvStore, type TvStatus } from './tv-store';

/**
 * Every state of adding, pairing and allowing a TV, named after the types of the module: a state that enters a type and not
 * the table below does not compile. The ones after the types are parts of a step that no type names.
 */
export type FlowState =
  | `status:${TvStatus}`
  | `add:${Exclude<AddStep, 'scan' | 'accept'>}`
  | `scan:${Exclude<AddScanOutcome, 'ok'>}`
  | `accept:${Exclude<AcceptPhase, 'failed'>}`
  | `failure:${AddFailure}`
  | `pair:${PairPhase}`
  | `adb:${AdbSheetPhase}`
  | `pc:${AccessPhase}`
  | 'add:reading-pcs'
  | 'add:pcs-failed'
  | 'add:no-way'
  | 'add:none'
  | 'add:saving'
  | 'scan:searching'
  | 'adb:on-the-tv'
  | 'status:trying';

/** One way to be in the state, against the real store and the real page. */
export interface Way {
  readonly how: string;
  /** Takes a screen that was just opened to the state. */
  readonly reach: (tv: Screen) => Promise<void>;
  /** What the API, the PC or the phone answers before the screen opens. */
  readonly given?: (world: World) => void;
  /**
   * Something is awaited: after `ms` with no answer at all, the screen goes by itself to `then`, with the button `tap` when it
   * is not the one of that row.
   */
  readonly wait?: {
    readonly ms: number;
    readonly then: FlowState | 'closed';
    readonly tap?: string;
  };
  /** The button that takes the person ahead, when it is not the one of the row. */
  readonly tap?: string;
  /** What the person reads, when it is not what the row says. */
  readonly shows?: string;
}

export interface Row {
  /** What the person reads. */
  readonly shows: string;
  /** The button that takes the person ahead. */
  readonly tap?: string;
  /** Nothing here can solve it: the button or the link that takes the person out. */
  readonly leave?: string;
  readonly ways: readonly Way[];
}

export const SECOND = 1_000;
export const BACK_HOME = 'Voltar ao Início';

export const problem = (status: number, kind = '', extra: Record<string, unknown> = {}) =>
  new HttpErrorResponse({
    status,
    error: { type: `https://uniover.app/problems/${kind}`, status, ...extra },
  });
export const agentError = (code: string) => problem(502, 'command-failed', { agentError: code });

export const HOT = { power: 'on', volume: 22, connection: 'hot', agentOnline: true };
export const NOT_PAIRED = { ...HOT, connection: 'not_paired' };
export const AWAY = { ...HOT, connection: 'disconnected', power: 'unknown' };
export const CASA = {
  id: 'casa',
  name: 'Casa',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
};
export const APP_ONLY = { ...CASA, agentSlug: null, appOnly: true, online: false };
export const FRESH_PC = { slug: 'pc-sala', name: 'pc-da-sala', online: true };
export const SAMSUNG = { id: 'n1', kind: 'samsung', name: 'Samsung', controlled: true };
export const ANDROID = { id: 'n2', kind: 'android', name: 'TCL', controlled: true };
const LEASE = { supported: true, seconds: 15 };

/** An answer of the API: a body, a refusal, or `NEVER`. */
type Answer = unknown;
type Route = Answer | ((request: HttpRequest<unknown>) => Answer);

/** The API, the stream and the phone, all fake. What is not listed answers with an empty body. */
class World {
  readonly events = new Subject<StreamEvent>();
  readonly online = signal(true);
  readonly serverState = signal<ServerState>('ok');
  plugin: FakeTvPlugin | null = null;
  /** The TVs this account paired on this phone: id of the app and TV of the account (`null`: only of the phone). */
  links: Record<string, string | null> = {};
  permissions: readonly string[] | null = null;
  /** This account may choose the TV of the PC. */
  mayChoose = false;

  readonly routes: Record<string, Route> = {
    'GET /tvs': { items: [CASA] },
    'GET /state': HOT,
    'GET /shortcuts': [],
    'GET /config': { agents: [FRESH_PC] },
    'GET /tvs/nearby': { status: 'ok', items: [SAMSUNG] },
    'POST /tvs': { id: 'nova' },
    'POST /permission/lease': LEASE,
    'GET /permission': { items: [] },
    'GET /power/schedule': { active: null, last: null },
  };

  /** The app, with the phone's own way to the TVs. */
  phone(links: World['links'] = {}, family = 'android'): FakeTvPlugin {
    this.plugin = createFakeTvPlugin();
    this.plugin.tellsAccount();
    for (const id of Object.keys(links)) this.plugin.has(id, 'Sala', family);
    this.plugin.install();
    this.links = links;
    return this.plugin;
  }

  handle(request: HttpRequest<unknown>): Observable<HttpResponse<unknown>> {
    const path = request.url.replace(/^\/api\/v1\/tv/, '');
    const route = this.routes[`${request.method} ${path}`] ?? null;
    const answer = typeof route === 'function' ? (route(request) as Answer) : route;
    if (answer === NEVER) return NEVER;
    if (answer instanceof HttpErrorResponse) return throwError(() => answer);
    return of(new HttpResponse({ status: 200, body: answer }));
  }
}

const words = (text: string | null | undefined) => text?.replace(/\s+/g, ' ').trim() ?? '';

/** The TV page over the real store, with the clock in the hands of the test. */
class Screen {
  private readonly fixture = TestBed.createComponent(TvPage);
  readonly root: HTMLElement = this.fixture.nativeElement;

  constructor(readonly world: World) {}

  async pass(ms: number): Promise<void> {
    await vi.advanceTimersByTimeAsync(ms);
    this.fixture.detectChanges();
    await vi.advanceTimersByTimeAsync(0);
    this.fixture.detectChanges();
  }

  /** Lets what was already answered reach the screen, painting included. */
  async settle(): Promise<void> {
    for (let turn = 0; turn < 4; turn++) await this.pass(0);
  }

  destroy(): void {
    this.fixture.destroy();
  }

  private part<T>(type: Type<T>): T | null {
    return (this.fixture.debugElement.query(By.directive(type))?.componentInstance as T) ?? null;
  }

  /** Where the person is: in the step by step, in the pairing sheet, in the permission of the TV or just at the remote. */
  state(): FlowState {
    const add = this.part(TvAddFlow)?.['flow'];
    if (add) {
      const step = add.step();
      if (step === 'scan') {
        if (add.pcsFailed()) return 'add:pcs-failed';
        if (add.pcs() === null) return 'add:reading-pcs';
        if (add.noWay()) return 'add:no-way';
        const status = add.scanStatus();
        return status === null || status === 'ok' ? 'scan:searching' : `scan:${status}`;
      }
      if (step === 'accept') {
        const phase = add.phase();
        return phase === 'failed' ? `failure:${add.failure()}` : `accept:${phase}`;
      }
      if (step === 'found' && add.found().length === 0) return 'add:none';
      if (step === 'done' && this.part(TvAddFlow)!['finishing']()) return 'add:saving';
      return `add:${step}`;
    }
    const pair = this.part(PairSheet);
    if (pair) return `pair:${pair['phase']()}`;
    if (this.part(PcAccessSheet)) return `pc:${TestBed.inject(TvPhoneAccess).phase()}`;
    const adb = TestBed.inject(TvAdbPermission);
    if (adb.waiting()) return 'adb:on-the-tv';
    if (adb.sheetOpen()) return `adb:${adb.phase()}`;
    if (TestBed.inject(TvRetry).retrying()) return 'status:trying';
    return `status:${TestBed.inject(TvStore).status()}`;
  }

  /** The surface in front of the person: an open sheet leaves the page behind it out of reach. */
  private get front(): HTMLElement {
    const open = [...this.root.querySelectorAll<HTMLElement>('dialog[open]')].at(-1);
    return open ?? this.root;
  }

  text(): string {
    const names = [...this.front.querySelectorAll('[aria-label]')].map((item) =>
      item.getAttribute('aria-label'),
    );
    return words([this.front.textContent, ...names].join(' '));
  }

  /** The button or the link with this name that the person can tap now. */
  find(name: string): HTMLElement | null {
    const all = [...this.front.querySelectorAll<HTMLElement>('button:not(:disabled), a[href]')];
    return (
      all.find((item) => (item.getAttribute('aria-label') ?? words(item.textContent)) === name) ??
      null
    );
  }

  async tap(...names: string[]): Promise<void> {
    for (const name of names) {
      const button = this.find(name);
      if (!button) throw new Error(`"${name}" is not on the screen: ${this.text()}`);
      button.click();
      await this.settle();
    }
  }

  async type(selector: string, value: string): Promise<void> {
    const field = this.root.querySelector<HTMLInputElement>(selector)!;
    field.value = value;
    field.dispatchEvent(new Event('input'));
    await this.settle();
  }

  async told(state: object): Promise<void> {
    const data = JSON.stringify({ ...HOT, ...state });
    this.world.events.next({ type: 'tv.state', data, lastEventId: '' });
    await this.settle();
  }

  /** The screen says that something is under way. */
  busy(): boolean {
    const signs = '.ui-spinner, .wait .ring, [aria-busy="true"]';
    // A notice on its way out is still drawn for an instant.
    return [...this.front.querySelectorAll(signs)].some(
      (sign) => !sign.closest('.tv-notice:not(.shown)'),
    );
  }

  // The paths of the person, shared by the rows.

  async openAdd(): Promise<void> {
    this.fixture.componentInstance['addOpen'].set(true);
    await this.settle();
  }

  /** Touches the TV of the list. */
  async toAccept(): Promise<void> {
    await this.openAdd();
    this.front.querySelector<HTMLElement>('.cards button')!.click();
    await this.settle();
  }

  /** The tap that opens the sheet asks the TV for the code. */
  async toPairCode(): Promise<void> {
    await this.tap('Parear');
  }
}

export const nothing = async () => undefined;
export const waits = (ms: number, then: FlowState | 'closed', tap?: string) => ({ ms, then, tap });
/** The PC finds this TV. */
export const finds =
  (tv: object, routes: Record<string, Route> = {}) =>
  (world: World) => {
    Object.assign(world.routes, { 'GET /tvs/nearby': { status: 'ok', items: [tv] } }, routes);
  };
export const answers = (routes: Record<string, Route>) => (world: World) =>
  void Object.assign(world.routes, routes);
/** The phone finds and pairs the TV itself, in the step by step. */
export const byPhone =
  (change: (plugin: FakeTvPlugin) => void = () => undefined) =>
  (world: World) => {
    world.routes['GET /config'] = { agents: [] };
    change(world.phone());
  };
/** The TV in use lost the pairing with the PC. */
export const unpaired =
  (routes: Record<string, Route> = {}) =>
  (world: World) =>
    void Object.assign(world.routes, { 'GET /state': NOT_PAIRED }, routes);
/** The TV of the account has no PC, and this phone may pair with it. */
export const pairsByPhone =
  (change: (plugin: FakeTvPlugin) => void = () => undefined, links: World['links'] = {}) =>
  (world: World) => {
    world.routes['GET /tvs'] = { items: [APP_ONLY] };
    change(world.phone(links));
  };
export const startPhonePairing = (tv: Screen) => tv.tap('Parear este celular');
export const silent = () => new Promise<never>(() => undefined);
/** With a code the PC answers this; without it, the TV shows the code. */
export const toTheCode = (answer: Answer) => (request: HttpRequest<unknown>) =>
  (request.body as { code?: string }).code === undefined ? null : answer;
/** The PC lost the permission it had, and the person asks for it again. */
export const asksAdb = async (tv: Screen) => {
  await tv.told({ adbPermission: 'missing', adbPermissionReason: 'tv_forgot' });
  await tv.tap('Pedir');
};
export const adbAnswers = (answer: Answer, routes: Record<string, Route> = {}) =>
  answers({ 'POST /shortcuts/refresh': answer, ...routes });
export const failsWith = (how: string, answer: Answer): Way => ({
  how,
  given: answers({ 'GET /tvs/nearby': answer }),
  reach: (tv) => tv.openAdd(),
});
/** The API refuses to create the TV, or the TV refuses the code. */
export const pairRefuses = (how: string, answer: Answer): Way => ({
  how,
  given: finds(ANDROID, { 'POST /pair': answer }),
  reach: (tv) => tv.toAccept(),
});
export const pairSheetRefuses = (how: string, answer: Answer): Way => ({
  how,
  given: unpaired({ 'POST /pair': answer }),
  reach: (tv) => tv.toPairCode(),
});
export const switchFails = (how: string, status: string): Way => ({
  how,
  given: finds({ ...SAMSUNG, controlled: false }, { 'POST /tvs/nearby/select': { status } }),
  reach: (tv) => tv.toAccept(),
});

/** How long a state that waits for the person is watched. */
const REST_MS = 10 * 60 * SECOND;
/** A wait may end a little after its limit: the painting and the opening of the screen on the TV come before it. */
const SLACK_MS = 3 * SECOND;
const STRIDE_MS = 10 * SECOND;

export function signIn(id: string, permissions: readonly string[] | null): void {
  TestBed.inject(SessionState).setUser({
    id,
    email: `${id}@example.com`,
    displayName: id,
    role: permissions ? 'guest' : 'owner',
    ...(permissions ? { permissions } : {}),
  });
}

/** Registers the cases of a part of the table; `unreached` are its states that no way reaches. */
export function describeFlow<S extends FlowState>(
  title: string,
  table: Readonly<Record<S, Row>>,
  unreached: readonly S[],
): void {
  const states = Object.keys(table) as S[];
  const rows: Readonly<Partial<Record<FlowState, Row>>> = table;
  const every = states.flatMap((state) =>
    table[state].ways.map((way) => [`${state}: ${way.how}`, state, way] as const),
  );

  describe(title, () => {
    let screen: Screen | null = null;
    let world: World | null = null;

    const open = async (way: Way): Promise<Screen> => {
      const given = new World();
      world = given;
      way.given?.(given);
      TestBed.configureTestingModule({
        providers: [
          provideRouter([{ path: 'tv', children: [] }]),
          provideHttpClient(),
          { provide: HttpBackend, useValue: given },
          { provide: StreamService, useValue: { open: () => given.events.asObservable() } },
          { provide: TV_CHOICE_RIGHT, useValue: () => Promise.resolve(given.mayChoose) },
          {
            provide: ConnectivityService,
            useValue: {
              online: given.online,
              serverState: given.serverState,
              quiet: () => false,
            },
          },
        ],
      });
      signIn('1', given.permissions);
      if (given.plugin && Object.keys(given.links).length > 0) {
        const phones = TestBed.inject(PhoneTvs);
        for (const [id, tvId] of Object.entries(given.links)) phones.move(id, tvId!);
      }
      screen = new Screen(given);
      await screen.settle();
      await way.reach(screen);
      return screen;
    };

    beforeEach(() => {
      localStorage.clear();
      sessionStorage.clear();
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
      });
      vi.setSystemTime(new Date(2026, 9, 19, 14, 30));
    });

    afterEach(() => {
      screen?.destroy();
      screen = null;
      world?.plugin?.remove();
      vi.useRealTimers();
      localStorage.clear();
      sessionStorage.clear();
    });

    it('reaches every state of the types, but the one the screen never shows', () => {
      expect(states.filter((state) => table[state].ways.length === 0)).toEqual(unreached);
    });

    it('gives a way out of every state in which nothing is awaited', () => {
      const stuck = states.filter((state) => {
        const { tap, leave, ways } = table[state];
        return ways.some((way) => !way.wait && !way.tap && !tap && !leave);
      });
      expect(stuck).toEqual([]);
    });

    it('ends every wait where the person has something to tap', () => {
      const ends = every.flatMap(([, , way]) => (way.wait ? [way.wait.then] : []));
      expect(ends.filter((state) => state !== 'closed' && !rows[state]?.tap)).toEqual([]);
    });

    it.each(every)('%s', async (_name, state, way) => {
      const tv = await open(way);
      const row = table[state];
      expect(tv.state()).toBe(state);
      expect(tv.text()).toContain(way.shows ?? row.shows);

      if (way.wait) {
        let passed = 0;
        // The screen is painted once for each step, and one for each second of a long wait does not fit
        // in the time of a test. Only the last seconds go one by one.
        while (tv.state() === state && passed <= way.wait.ms + SLACK_MS) {
          const step = passed + STRIDE_MS < way.wait.ms ? STRIDE_MS : SECOND;
          await tv.pass(step);
          passed += step;
        }
        const { then } = way.wait;
        expect(then === 'closed' ? tv.state().split(':')[0] : tv.state(), `${passed} ms`).toBe(
          then === 'closed' ? 'status' : then,
        );
        // The limit is the one written here, not a shorter one.
        expect(passed).toBeGreaterThanOrEqual(way.wait.ms - SECOND);
        if (then !== 'closed') {
          const next = (way.wait.tap ?? rows[then]!.tap)!;
          expect(tv.find(next), next).not.toBeNull();
        }
        return;
      }

      // Nothing is awaited, so nothing on the screen may say so, and the way out is there and stays there.
      const wayOut = (way.tap ?? row.tap ?? row.leave)!;
      expect(tv.find(wayOut), wayOut).not.toBeNull();
      expect(tv.busy()).toBe(false);
      for (let passed = 0; passed < REST_MS; passed += 30 * SECOND) await tv.pass(30 * SECOND);
      expect(tv.state()).toBe(state);
      expect(tv.find(wayOut), `${wayOut}, later`).not.toBeNull();
    });
  });
}

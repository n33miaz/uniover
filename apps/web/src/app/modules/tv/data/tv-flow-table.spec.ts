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
import { ConnectivityService, ServerState } from '../../../core/connectivity/connectivity.service';
import { SessionState } from '../../../core/session/session-state';
import { StreamEvent, StreamService } from '../../../core/sse/stream.service';
import { TvPage } from '../tv-page';
import { type PairPhase, PairSheet } from '../ui/pair-sheet';
import { TvAddFlow } from '../ui/tv-add-flow';
import { type FakeTvPlugin, createFakeTvPlugin } from './transport/fake-tv-plugin';
import { PhoneTvs } from './transport/phone-tvs';
import { type AdbSheetPhase, TvAdbPermission } from './tv-adb-permission';
import type { AddFailure } from './tv-add-failure';
import type { AcceptPhase, AddScanOutcome, AddStep } from './tv-add-steps';
import { TvRetry } from './tv-retry';
import { TvStore, type TvStatus } from './tv-store';

/**
 * Every state of adding, pairing and allowing a TV, named after the types of the module: a state that enters a type and not
 * the table below does not compile. The ones after the types are parts of a step that no type names.
 */
type FlowState =
  | `status:${TvStatus}`
  | `add:${Exclude<AddStep, 'scan' | 'accept'>}`
  | `scan:${Exclude<AddScanOutcome, 'ok'>}`
  | `accept:${Exclude<AcceptPhase, 'failed'>}`
  | `failure:${AddFailure}`
  | `pair:${PairPhase}`
  | `adb:${AdbSheetPhase}`
  | 'add:reading-pcs'
  | 'add:pcs-failed'
  | 'add:saving'
  | 'scan:searching'
  | 'adb:on-the-tv'
  | 'status:trying';

/** One way to be in the state, against the real store and the real page. */
interface Way {
  readonly how: string;
  /** Takes a screen that was just opened to the state. */
  readonly reach: (tv: Screen) => Promise<void>;
  /** What the API, the PC or the phone answers before the screen opens. */
  readonly given?: (world: World) => void;
  /** Something is awaited: after `ms` with no answer at all, the screen goes by itself to `then`. */
  readonly wait?: { readonly ms: number; readonly then: FlowState | 'closed' };
  /** The button that takes the person ahead, when it is not the one of the row. */
  readonly tap?: string;
}

interface Row {
  /** What the person reads. */
  readonly shows: string;
  /** The button that takes the person ahead. */
  readonly tap?: string;
  /** Nothing here can solve it: the button or the link that takes the person out. */
  readonly leave?: string;
  readonly ways: readonly Way[];
}

const SECOND = 1_000;
const BACK_HOME = 'Voltar ao Início';

const problem = (status: number, kind = '', extra: Record<string, unknown> = {}) =>
  new HttpErrorResponse({
    status,
    error: { type: `https://uniover.app/problems/${kind}`, status, ...extra },
  });
const agentError = (code: string) => problem(502, 'command-failed', { agentError: code });

const HOT = { power: 'on', volume: 22, connection: 'hot', agentOnline: true };
const NOT_PAIRED = { ...HOT, connection: 'not_paired' };
const AWAY = { ...HOT, connection: 'disconnected', power: 'unknown' };
const CASA = {
  id: 'casa',
  name: 'Casa',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
};
const APP_ONLY = { ...CASA, agentSlug: null, appOnly: true, online: false };
const FRESH_PC = { slug: 'pc-sala', name: 'pc-da-sala', online: true };
const SAMSUNG = { id: 'n1', kind: 'samsung', name: 'Samsung', controlled: true };
const ANDROID = { id: 'n2', kind: 'android', name: 'TCL', controlled: true };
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
  phone(links: World['links'] = {}): FakeTvPlugin {
    this.plugin = createFakeTvPlugin();
    this.plugin.tellsAccount();
    for (const id of Object.keys(links)) this.plugin.has(id);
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
        const status = add.scanStatus();
        return status === null || status === 'ok' ? 'scan:searching' : `scan:${status}`;
      }
      if (step === 'accept') {
        const phase = add.phase();
        return phase === 'failed' ? `failure:${add.failure()}` : `accept:${phase}`;
      }
      if (step === 'pc' && add.pcs() === null) {
        return add.pcsFailed() ? 'add:pcs-failed' : 'add:reading-pcs';
      }
      if (step === 'done' && this.part(TvAddFlow)!['finishing']()) return 'add:saving';
      return `add:${step}`;
    }
    const pair = this.part(PairSheet);
    if (pair) return `pair:${pair['phase']()}`;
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
    const signs = '.ui-spinner, .radar, .wait .ring, [aria-busy="true"]';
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

  async toPcs(): Promise<void> {
    await this.openAdd();
    await this.tap('Começar');
  }

  async toFound(): Promise<void> {
    await this.toPcs();
    await this.tap('Procurar TVs');
  }

  async toAccept(): Promise<void> {
    await this.toFound();
    await this.tap('Conectar esta TV');
  }

  async toCode(): Promise<void> {
    await this.toAccept();
    await this.tap('Mostrar o código na TV');
  }

  async toPair(): Promise<void> {
    await this.tap('Parear');
  }

  async toPairCode(): Promise<void> {
    await this.toPair();
    await this.tap('Mostrar Código');
  }
}

const nothing = async () => undefined;
const waits = (ms: number, then: FlowState | 'closed') => ({ ms, then });
/** The PC finds this TV. */
const finds =
  (tv: object, routes: Record<string, Route> = {}) =>
  (world: World) => {
    Object.assign(world.routes, { 'GET /tvs/nearby': { status: 'ok', items: [tv] } }, routes);
  };
const answers = (routes: Record<string, Route>) => (world: World) =>
  void Object.assign(world.routes, routes);
/** The phone finds and pairs the TV itself, in the step by step. */
const byPhone =
  (change: (plugin: FakeTvPlugin) => void = () => undefined) =>
  (world: World) => {
    world.routes['GET /config'] = { agents: [] };
    change(world.phone());
  };
/** The TV in use lost the pairing with the PC. */
const unpaired =
  (routes: Record<string, Route> = {}) =>
  (world: World) =>
    void Object.assign(world.routes, { 'GET /state': NOT_PAIRED }, routes);
/** The TV of the account has no PC, and this phone may pair with it. */
const pairsByPhone =
  (change: (plugin: FakeTvPlugin) => void = () => undefined, links: World['links'] = {}) =>
  (world: World) => {
    world.routes['GET /tvs'] = { items: [APP_ONLY] };
    change(world.phone(links));
  };
const startPhonePairing = (tv: Screen) => tv.tap('Parear este celular', 'Procurar a TV');
const silent = () => new Promise<never>(() => undefined);
/** With a code the PC answers this; without it, the TV shows the code. */
const toTheCode = (answer: Answer) => (request: HttpRequest<unknown>) =>
  (request.body as { code?: string }).code === undefined ? null : answer;
/** The PC lost the permission it had, and the person asks for it again. */
const asksAdb = async (tv: Screen) => {
  await tv.told({ adbPermission: 'missing', adbPermissionReason: 'tv_forgot' });
  await tv.tap('Pedir');
};
const adbAnswers = (answer: Answer, routes: Record<string, Route> = {}) =>
  answers({ 'POST /shortcuts/refresh': answer, ...routes });
const failsWith = (how: string, answer: Answer): Way => ({
  how,
  given: answers({ 'GET /tvs/nearby': answer }),
  reach: (tv) => tv.toFound(),
});
/** The API refuses to create the TV, or the TV refuses the code. */
const pairRefuses = (how: string, answer: Answer): Way => ({
  how,
  given: finds(ANDROID, { 'POST /pair': answer }),
  reach: (tv) => tv.toCode(),
});
const pairSheetRefuses = (how: string, answer: Answer): Way => ({
  how,
  given: unpaired({ 'POST /pair': answer }),
  reach: (tv) => tv.toPairCode(),
});
const switchFails = (how: string, status: string): Way => ({
  how,
  given: finds({ ...SAMSUNG, controlled: false }, { 'POST /tvs/nearby/select': { status } }),
  reach: (tv) => tv.toAccept(),
});

const TABLE: Readonly<Record<FlowState, Row>> = {
  // The TV in use: ready, lost, in another network, refused.
  'status:hot': {
    shows: 'Conectada',
    tap: 'Desligar a TV',
    ways: [
      { how: 'the TV answers', reach: nothing },
      {
        how: 'the session sleeps, which the screen shows as ready',
        given: answers({ 'GET /state': { ...HOT, connection: 'hibernating' } }),
        reach: nothing,
      },
    ],
  },
  // Only `lastKnownStatus` tells it: the screen shows a session that sleeps as ready (above).
  'status:hibernating': { shows: '', ways: [] },
  'status:loading': {
    shows: 'Reconectando…',
    ways: [
      {
        how: 'the first reading gets no answer',
        given: answers({ 'GET /state': NEVER }),
        reach: nothing,
        wait: waits(8 * SECOND, 'status:unresponsive'),
      },
      {
        how: 'the list of TVs of another account is refused',
        reach: async (tv) => {
          tv.world.routes['GET /tvs'] = problem(500);
          signIn('outra', null);
          await tv.settle();
        },
        wait: waits(8 * SECOND, 'status:unresponsive'),
      },
      {
        how: 'the list of TVs of another account gets no answer',
        reach: async (tv) => {
          tv.world.routes['GET /tvs'] = NEVER;
          signIn('outra', null);
          await tv.settle();
        },
        wait: waits(8 * SECOND, 'status:unresponsive'),
      },
      {
        how: 'the phone does not say if it reaches its TV',
        given: (world) => {
          world.routes['GET /tvs'] = { items: [APP_ONLY] };
          world.phone({ velha: 'casa' }).wake.mockImplementation(silent);
        },
        reach: nothing,
        wait: waits(40 * SECOND, 'status:tv-unreachable'),
      },
    ],
  },
  'status:unresponsive': {
    shows: 'TV sem Resposta',
    tap: 'Tentar',
    ways: [
      {
        how: 'the first reading missed its deadline',
        given: answers({ 'GET /state': NEVER }),
        reach: (tv) => tv.pass(9 * SECOND),
      },
      {
        how: 'the list of TVs of another account did not come',
        reach: async (tv) => {
          tv.world.routes['GET /tvs'] = problem(500);
          signIn('outra', null);
          await tv.settle();
          await tv.pass(9 * SECOND);
        },
      },
      {
        how: 'the TV was turning on and never answered',
        reach: async (tv) => {
          tv.world.routes['GET /state'] = { ...HOT, connection: 'waking' };
          await tv.told({ connection: 'waking' });
          await tv.pass(61 * SECOND);
        },
      },
    ],
  },
  'status:trying': {
    shows: 'Estado do controle',
    ways: [
      {
        how: 'the PC is off, and the new try gets no answer',
        given: answers({
          'GET /state': { ...AWAY, agentOnline: false, offlineSince: '2026-10-19T14:02:00Z' },
        }),
        reach: async (tv) => {
          tv.world.routes['GET /state'] = NEVER;
          await tv.tap('Tentar');
        },
        wait: waits(25 * SECOND, 'status:pc-off'),
      },
      {
        how: 'the first reading got no answer, and neither does the new try',
        given: answers({ 'GET /state': NEVER }),
        reach: async (tv) => {
          await tv.pass(9 * SECOND);
          await tv.tap('Tentar');
        },
        wait: waits(25 * SECOND, 'status:unresponsive'),
      },
    ],
  },
  'status:tv-waking': {
    shows: 'Ligando',
    ways: [
      {
        how: 'the TV is turning on and never answers',
        reach: (tv) => tv.told({ connection: 'waking' }),
        wait: waits(60 * SECOND, 'status:unresponsive'),
      },
    ],
  },
  'status:tv-unreachable': {
    shows: 'TV sem Resposta',
    tap: 'Tentar',
    ways: [
      {
        how: 'the TV is off or moved to another network',
        given: answers({ 'GET /state': AWAY }),
        reach: nothing,
      },
    ],
  },
  'status:permission-needed': {
    shows: 'Aceite na TV',
    tap: 'Pedir',
    ways: [
      {
        how: 'the TV did not accept the PC',
        given: answers({
          'GET /state': AWAY,
          'GET /permission': { items: [{ tvId: 'casa', name: 'Casa' }] },
        }),
        reach: nothing,
      },
    ],
  },
  'status:not-paired': {
    shows: 'Pareie a TV',
    tap: 'Parear',
    ways: [{ how: 'the TV refuses the PC', given: unpaired(), reach: nothing }],
  },
  'status:pc-off': {
    shows: 'Falha ao Conectar',
    tap: 'Tentar',
    ways: [
      {
        how: 'the server knows since when the PC is off',
        given: answers({
          'GET /state': { ...AWAY, agentOnline: false, offlineSince: '2026-10-19T14:02:00Z' },
        }),
        reach: nothing,
      },
    ],
  },
  'status:agent-off': {
    shows: 'Falha ao Conectar',
    tap: 'Tentar',
    ways: [
      {
        how: 'the server only knows that the PC is off',
        given: answers({ 'GET /state': problem(503, 'agent-offline') }),
        reach: nothing,
      },
    ],
  },
  'status:unconfigured': {
    shows: 'Nenhuma TV configurada',
    tap: 'Configurar TV',
    ways: [
      {
        how: 'no PC was chosen for the TV',
        given: answers({
          'GET /state': problem(503, 'agent-not-configured'),
          'POST /wake': problem(503, 'agent-not-configured'),
        }),
        reach: nothing,
      },
    ],
  },
  'status:offline': {
    shows: 'Sem Conexão',
    leave: BACK_HOME,
    ways: [
      {
        how: 'this device has no network',
        reach: async (tv) => {
          tv.world.online.set(false);
          tv.world.serverState.set('offline');
          await tv.settle();
        },
      },
    ],
  },
  'status:app-unpaired': {
    shows: 'Falta parear',
    tap: 'Parear este celular',
    ways: [{ how: 'another phone paired the TV', given: pairsByPhone(), reach: nothing }],
  },
  'status:app-only': {
    shows: 'Esta TV funciona só pelo app Android',
    leave: BACK_HOME,
    ways: [
      {
        how: 'a TV without a PC, seen in a browser',
        given: answers({ 'GET /tvs': { items: [APP_ONLY] } }),
        reach: nothing,
      },
    ],
  },

  // Adding a TV.
  'add:intro': {
    shows: 'A TV é conectada pelo PC da sua casa',
    tap: 'Começar',
    ways: [{ how: 'the step by step opens', reach: (tv) => tv.openAdd() }],
  },
  'add:reading-pcs': {
    shows: 'Lendo os PCs…',
    ways: [
      {
        how: 'the list of PCs gets no answer',
        given: answers({ 'GET /config': NEVER }),
        reach: (tv) => tv.toPcs(),
        wait: waits(40 * SECOND, 'add:pcs-failed'),
      },
    ],
  },
  'add:pcs-failed': {
    shows: 'Não deu para ler os PCs agora.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the list of PCs is refused',
        given: answers({ 'GET /config': problem(500) }),
        reach: (tv) => tv.toPcs(),
      },
    ],
  },
  'add:pc': {
    shows: 'Por onde conectar a TV?',
    tap: 'Procurar TVs',
    ways: [
      { how: 'a PC is on', reach: (tv) => tv.toPcs() },
      {
        how: 'every PC is off',
        given: answers({ 'GET /config': { agents: [{ ...FRESH_PC, online: false }] } }),
        reach: (tv) => tv.toPcs(),
        tap: 'Atualizar a lista',
      },
      {
        how: 'the account has no PC',
        given: answers({ 'GET /config': { agents: [] } }),
        reach: (tv) => tv.toPcs(),
        tap: 'Atualizar a lista',
      },
    ],
  },
  'scan:searching': {
    shows: 'Procurando TVs na rede...',
    ways: [
      {
        how: 'the PC gets no answer',
        given: answers({ 'GET /tvs/nearby': NEVER }),
        reach: (tv) => tv.toFound(),
        wait: waits(40 * SECOND, 'scan:timeout'),
      },
      {
        how: 'the phone gets no answer',
        given: byPhone((plugin) => plugin.discover.mockImplementation(silent)),
        reach: (tv) => tv.toFound(),
        wait: waits(40 * SECOND, 'scan:timeout'),
      },
    ],
  },
  'scan:timeout': {
    shows: 'O PC não respondeu a tempo.',
    tap: 'Procurar de novo',
    ways: [
      {
        how: 'the search missed its deadline',
        given: answers({ 'GET /tvs/nearby': NEVER }),
        reach: async (tv) => {
          await tv.toFound();
          await tv.pass(41 * SECOND);
        },
      },
    ],
  },
  'scan:offline': {
    shows: 'O PC ficou sem conexão.',
    tap: 'Procurar de novo',
    ways: [failsWith('the PC went off', { status: 'offline' })],
  },
  'scan:unsupported': {
    shows: 'O conector deste PC é antigo e não procura TVs.',
    tap: 'Procurar de novo',
    ways: [failsWith('the PC is old', { status: 'unsupported' })],
  },
  'scan:busy': {
    shows: 'O PC já está procurando.',
    tap: 'Procurar de novo',
    ways: [failsWith('another search is on', { status: 'busy' })],
  },
  'scan:failed': {
    shows: 'A procura falhou.',
    tap: 'Procurar de novo',
    ways: [failsWith('the API fails', problem(500))],
  },
  'add:found': {
    shows: 'TVs encontradas',
    tap: 'Conectar esta TV',
    ways: [
      { how: 'one TV answers', reach: (tv) => tv.toFound() },
      {
        how: 'no TV answers',
        given: answers({ 'GET /tvs/nearby': { status: 'ok', items: [] } }),
        reach: (tv) => tv.toFound(),
        tap: 'Procurar de novo',
      },
    ],
  },
  'accept:switching': {
    shows: 'Trocando a TV do PC',
    ways: [
      {
        how: 'the PC does not answer the request',
        given: finds({ ...SAMSUNG, controlled: false }, { 'POST /tvs/nearby/select': NEVER }),
        reach: (tv) => tv.toAccept(),
        wait: waits(40 * SECOND, 'failure:timeout'),
      },
      {
        how: 'the PC never shows the TV as its own',
        given: finds(
          { ...SAMSUNG, controlled: false },
          { 'POST /tvs/nearby/select': { status: 'ok' } },
        ),
        reach: (tv) => tv.toAccept(),
        wait: waits(120 * SECOND, 'failure:switch'),
      },
    ],
  },
  'accept:creating': {
    shows: 'Falando com a TV...',
    ways: [
      {
        how: 'the API does not say if the TV was created',
        given: answers({ 'POST /tvs': NEVER }),
        reach: (tv) => tv.toAccept(),
        wait: waits(30 * SECOND, 'failure:failed'),
      },
      {
        how: 'the API does not say if the TV of the PC still knows it',
        given: finds(ANDROID, {
          'GET /config': { agents: [{ slug: 'pc-casa', name: 'pc-de-casa', online: true }] },
          'GET /state': NOT_PAIRED,
        }),
        reach: async (tv) => {
          await tv.toFound();
          tv.world.routes['GET /state'] = NEVER;
          await tv.tap('Conectar esta TV');
        },
        wait: waits(15 * SECOND, 'failure:failed'),
      },
    ],
  },
  'accept:asking': {
    shows: 'A TV vai mostrar',
    ways: [
      {
        how: 'the PC does not say if the TV shows the question',
        given: answers({ 'POST /permission/request': NEVER }),
        reach: (tv) => tv.toAccept(),
        wait: waits(18 * SECOND, 'failure:failed'),
      },
      {
        how: 'the PC does not say if the TV shows the code',
        given: finds(ANDROID, { 'POST /pair': NEVER }),
        reach: (tv) => tv.toCode(),
        wait: waits(40 * SECOND, 'failure:timeout'),
      },
      {
        how: 'the TV does not answer the phone',
        given: byPhone((plugin) => plugin.pairStart.mockImplementation(silent)),
        reach: (tv) => tv.toCode(),
        wait: waits(40 * SECOND, 'failure:timeout'),
      },
    ],
  },
  'accept:waiting': {
    shows: 'Aguardando você aceitar na TV...',
    ways: [
      {
        how: 'nobody accepts, and the API cannot tell',
        reach: (tv) => tv.toAccept(),
        wait: waits(60 * SECOND, 'accept:confirm'),
      },
      {
        how: 'nobody accepts, and the phone tells',
        given: byPhone((plugin) => plugin.pairStart.mockResolvedValue({ method: 'allow' })),
        reach: (tv) => tv.toCode(),
        wait: waits(60 * SECOND, 'accept:expired'),
      },
    ],
  },
  'accept:confirm': {
    shows: 'O aviso sumiu da TV.',
    tap: 'Já apertei Permitir',
    ways: [
      {
        how: 'the question left the TV',
        reach: async (tv) => {
          await tv.toAccept();
          await tv.pass(63 * SECOND);
        },
      },
    ],
  },
  'accept:expired': {
    shows: 'O aviso expirou',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the phone knows that nobody accepted',
        given: byPhone((plugin) => plugin.pairStart.mockResolvedValue({ method: 'allow' })),
        reach: async (tv) => {
          await tv.toCode();
          await tv.pass(61 * SECOND);
        },
      },
    ],
  },
  'accept:show-code': {
    shows: 'a TV mostra um código de 6 caracteres',
    tap: 'Mostrar o código na TV',
    ways: [{ how: 'the TV pairs by code', given: finds(ANDROID), reach: (tv) => tv.toAccept() }],
  },
  'accept:code': {
    shows: 'Código da TV (0-9 e A-F)',
    ways: [
      {
        how: 'the PC waits for the code',
        given: finds(ANDROID),
        reach: (tv) => tv.toCode(),
        wait: waits(180 * SECOND, 'failure:code'),
      },
      {
        how: 'the phone waits for the code',
        given: byPhone(),
        reach: (tv) => tv.toCode(),
        wait: waits(180 * SECOND, 'failure:code'),
      },
    ],
  },
  'failure:taken': {
    shows: 'Este PC já tem uma TV.',
    tap: 'Escolher outro PC',
    ways: [
      {
        how: 'the API knows a TV this list does not',
        given: answers({ 'POST /tvs': problem(409) }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'failure:unreachable': {
    shows: 'A TV não respondeu ao PC.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the TV does not answer the PC',
        given: answers({ 'POST /permission/request': agentError('tv_unreachable') }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'failure:unsupported': {
    shows: 'O conector deste PC é antigo.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the PC cannot ask',
        given: answers({ 'POST /permission/request': problem(409, 'permission-unsupported') }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'failure:code': {
    shows: 'O código não serviu ou venceu.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the TV refuses the code',
        given: finds(ANDROID, { 'POST /pair': toTheCode(agentError('invalid_code')) }),
        reach: async (tv) => {
          await tv.toCode();
          await tv.type('input.code', 'A3F09C');
          await tv.tap('Conectar');
        },
      },
    ],
  },
  'failure:wait': {
    shows: 'Espere alguns segundos',
    tap: 'Tentar de Novo',
    ways: [pairRefuses('two codes were asked too fast', problem(429))],
  },
  'failure:stepup': {
    shows: 'A passkey não foi confirmada.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the passkey was closed',
        given: answers({ 'POST /tvs': problem(403, 'step-up-required') }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'failure:timeout': {
    shows: 'A TV não respondeu a tempo.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the request for the code missed its deadline',
        given: finds(ANDROID, { 'POST /pair': NEVER }),
        reach: async (tv) => {
          await tv.toCode();
          await tv.pass(41 * SECOND);
        },
      },
    ],
  },
  'failure:offline': {
    shows: 'O PC ficou sem conexão.',
    tap: 'Tentar de Novo',
    ways: [switchFails('the PC went off before the switch', 'offline')],
  },
  'failure:gone': {
    shows: 'A TV não apareceu mais na rede do PC.',
    tap: 'Procurar de novo',
    ways: [switchFails('the TV left the network of the PC', 'not_found')],
  },
  'failure:switch': {
    shows: 'O PC não confirmou a troca de TV.',
    tap: 'Tentar de Novo',
    ways: [
      {
        ...switchFails('the PC never confirmed', 'ok'),
        reach: async (tv) => {
          await tv.toAccept();
          await tv.pass(121 * SECOND);
        },
      },
    ],
  },
  'failure:permission': {
    shows: 'Sua conta não pode controlar a TV',
    leave: 'Voltar',
    ways: [
      {
        how: 'the account lost the control of the TV on the way',
        given: (world) => {
          world.permissions = ['module:tv', 'tv:control'];
          world.routes['GET /config/agent'] = { agents: [{ ...FRESH_PC, tvId: 'casa' }] };
          world.routes['GET /tvs/nearby'] = {
            status: 'ok',
            items: [{ ...SAMSUNG, controlled: false }],
          };
        },
        reach: async (tv) => {
          await tv.toFound();
          const go = tv.find('Conectar esta TV')!;
          signIn('1', ['module:tv']);
          go.click();
          await tv.settle();
        },
      },
    ],
  },
  'failure:failed': {
    shows: 'Não deu para conectar agora.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the API fails',
        given: answers({ 'POST /tvs': problem(500) }),
        reach: (tv) => tv.toAccept(),
      },
    ],
  },
  'add:done': {
    shows: 'TV conectada',
    tap: 'Concluir',
    ways: [
      {
        how: 'the TV accepted',
        reach: async (tv) => {
          await tv.toAccept();
          await tv.tap('Já apertei Permitir');
        },
      },
      {
        how: 'the TV accepted the phone, which then does not tell its TVs again',
        given: byPhone(),
        reach: async (tv) => {
          await tv.toCode();
          tv.world.plugin!.list.mockImplementation(silent);
          await tv.type('input.code', 'A3F09C');
          await tv.tap('Conectar');
          await tv.pass(11 * SECOND);
        },
      },
    ],
  },
  'add:saving': {
    shows: 'TV conectada',
    ways: [
      {
        how: 'the list of TVs gets no answer',
        reach: async (tv) => {
          await tv.toAccept();
          await tv.tap('Já apertei Permitir');
          tv.world.routes['GET /tvs'] = NEVER;
          await tv.tap('Concluir');
        },
        wait: waits(40 * SECOND, 'closed'),
      },
      {
        how: 'the phone does not say which TV it is',
        given: (world) => {
          byPhone()(world);
          // No other TV of the account may be this one, so nothing is asked of the person.
          world.routes['GET /tvs'] = { items: [{ ...CASA, kind: 'roku' }] };
        },
        reach: async (tv) => {
          await tv.toCode();
          await tv.type('input.code', 'A3F09C');
          await tv.tap('Conectar');
          tv.world.plugin!.accountHash.mockImplementation(silent);
          await tv.tap('Concluir');
        },
        wait: waits(10 * SECOND, 'closed'),
      },
    ],
  },

  // Pairing again a TV that refuses the PC or the phone.
  'pair:intro': {
    shows: 'A TV vai mostrar um código de 6 caracteres',
    tap: 'Mostrar Código',
    ways: [{ how: 'the sheet opens', given: unpaired(), reach: (tv) => tv.toPair() }],
  },
  'pair:asking': {
    shows: 'A TV vai mostrar um código na tela.',
    ways: [
      {
        how: 'the PC does not answer',
        given: unpaired({ 'POST /pair': NEVER }),
        reach: (tv) => tv.toPairCode(),
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
      {
        how: 'the TV does not answer the phone',
        given: pairsByPhone((plugin) => plugin.pairStart.mockImplementation(silent)),
        reach: startPhonePairing,
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
    ],
  },
  'pair:searching': {
    shows: 'Procurando a TV na rede do celular…',
    ways: [
      {
        how: 'the phone does not end the search',
        given: pairsByPhone((plugin) => plugin.discover.mockImplementation(silent)),
        reach: startPhonePairing,
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
    ],
  },
  'pair:choose': {
    shows: 'Qual é a TV que você quer parear?',
    tap: 'Quarto',
    ways: [
      {
        how: 'the phone finds two',
        given: pairsByPhone((plugin) =>
          plugin.discover.mockResolvedValue({
            tvs: [
              { id: 'f1', family: 'android', name: 'Sala' },
              { id: 'f2', family: 'android', name: 'Quarto' },
            ],
          }),
        ),
        reach: startPhonePairing,
      },
    ],
  },
  'pair:entry': {
    shows: 'Digite o código que aparece na TV.',
    ways: [
      {
        how: 'the PC waits for the code',
        given: unpaired(),
        reach: (tv) => tv.toPairCode(),
        wait: waits(180 * SECOND, 'pair:refused'),
      },
      {
        how: 'the phone waits for the code',
        given: pairsByPhone(),
        reach: startPhonePairing,
        wait: waits(180 * SECOND, 'pair:refused'),
      },
    ],
  },
  'pair:pairing': {
    shows: 'Pareando…',
    ways: [
      {
        how: 'the PC does not answer',
        given: unpaired({ 'POST /pair': toTheCode(NEVER) }),
        reach: async (tv) => {
          await tv.toPairCode();
          await tv.type('input.code', 'A3F09C');
          await tv.tap('Parear');
        },
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
      {
        how: 'the TV took the code and stays not paired',
        given: unpaired(),
        reach: async (tv) => {
          await tv.toPairCode();
          await tv.type('input.code', 'A3F09C');
          await tv.tap('Parear');
        },
        wait: waits(20 * SECOND, 'pair:unconfirmed'),
      },
      {
        how: 'the TV does not answer the phone',
        given: pairsByPhone((plugin) => plugin.pairFinish.mockImplementation(silent)),
        reach: async (tv) => {
          await startPhonePairing(tv);
          await tv.type('input.code', 'A3F09C');
          await tv.tap('Parear');
        },
        wait: waits(40 * SECOND, 'pair:unreachable'),
      },
    ],
  },
  'pair:allow': {
    shows: 'escolha Permitir no aviso',
    ways: [
      {
        how: 'nobody accepts',
        given: pairsByPhone((plugin) => plugin.pairStart.mockResolvedValue({ method: 'allow' })),
        reach: startPhonePairing,
        wait: waits(60 * SECOND, 'pair:expired'),
      },
    ],
  },
  'pair:done': {
    shows: 'TV pareada.',
    tap: 'Pronto',
    ways: [
      {
        how: 'the TV accepted the code',
        given: unpaired(),
        reach: async (tv) => {
          await tv.toPairCode();
          await tv.type('input.code', 'A3F09C');
          await tv.tap('Parear');
          tv.world.routes['GET /state'] = HOT;
          await tv.told(HOT);
          await tv.pass(SECOND);
        },
      },
    ],
  },
  'pair:expired': {
    shows: 'Ninguém aceitou na TV.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the question left the TV',
        given: pairsByPhone((plugin) => plugin.pairStart.mockResolvedValue({ method: 'allow' })),
        reach: async (tv) => {
          await startPhonePairing(tv);
          await tv.pass(61 * SECOND);
        },
      },
    ],
  },
  'pair:another': {
    shows: 'Este aparelho já é outra TV da sua conta.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the TV found is another one of the account',
        given: (world) => {
          world.routes['GET /tvs'] = {
            items: [APP_ONLY, { ...APP_ONLY, id: 'quarto', name: 'Quarto', isDefault: false }],
          };
          world.phone({ n1: 'quarto' });
        },
        reach: async (tv) => {
          await startPhonePairing(tv);
          await tv.type('input.code', 'A3F09C');
          await tv.tap('Parear');
        },
      },
    ],
  },
  'pair:unreachable': {
    shows: 'A TV não respondeu.',
    tap: 'Tentar de Novo',
    ways: [pairSheetRefuses('the PC is off', problem(503, 'agent-offline'))],
  },
  'pair:refused': {
    shows: 'O código não serviu ou venceu.',
    tap: 'Tentar de Novo',
    ways: [pairSheetRefuses('the TV closed the pairing', agentError('pair_closed'))],
  },
  'pair:unconfirmed': {
    shows: 'A TV não aceitou o pareamento.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the TV stayed not paired',
        given: unpaired(),
        reach: async (tv) => {
          await tv.toPairCode();
          await tv.type('input.code', 'A3F09C');
          await tv.tap('Parear');
          await tv.pass(21 * SECOND);
        },
      },
    ],
  },
  'pair:wait': {
    shows: 'Espere alguns segundos',
    tap: 'Tentar de Novo',
    ways: [pairSheetRefuses('two codes were asked too fast', problem(429))],
  },
  'pair:failed': {
    shows: 'Não consegui parear agora.',
    tap: 'Tentar de Novo',
    ways: [pairSheetRefuses('the API fails', problem(500))],
  },
  'pair:unsupported': {
    shows: 'O computador da TV precisa ser atualizado',
    leave: 'Fechar',
    ways: [pairSheetRefuses('the PC is old', problem(409, 'pair-unsupported'))],
  },
  'pair:forbidden': {
    shows: 'Só quem administra o app pode parear a TV.',
    leave: 'Fechar',
    ways: [pairSheetRefuses('the account may not pair', problem(403, 'forbidden'))],
  },

  // The permission on the TV, for the apps.
  'adb:intro': {
    shows: 'Aceite na TV',
    tap: 'Pedir',
    ways: [
      {
        how: 'the TV forgot the PC',
        reach: (tv) => tv.told({ adbPermission: 'missing', adbPermissionReason: 'tv_forgot' }),
      },
    ],
  },
  'adb:asking': {
    shows: 'Marque Sempre permitir',
    ways: [
      {
        how: 'the PC does not answer',
        given: adbAnswers(NEVER),
        reach: asksAdb,
        wait: waits(45 * SECOND, 'adb:noanswer'),
      },
      {
        how: 'the PC does not say if it took the new device as the TV',
        given: adbAnswers(agentError('adb_device_changed'), { 'POST /adb/rebind': NEVER }),
        reach: async (tv) => {
          await asksAdb(tv);
          await tv.tap('É a mesma TV', 'Sim, é a mesma');
        },
        wait: waits(45 * SECOND, 'adb:noanswer'),
      },
      {
        how: 'the TV does not answer the phone',
        given: (world) => {
          world.routes['GET /tvs'] = { items: [APP_ONLY] };
          world.phone({ velha: 'casa' }).allowAdb.mockImplementation(silent);
        },
        reach: async (tv) => {
          tv.world.plugin!.state('velha', { adb: 'missing' });
          await tv.settle();
          await tv.tap('Pedir');
        },
        wait: waits(45 * SECOND, 'adb:unreachable'),
      },
    ],
  },
  'adb:on-the-tv': {
    shows: 'Marque Sempre permitir',
    ways: [
      {
        how: 'nobody accepts',
        given: adbAnswers(NEVER, { 'GET /state': { ...HOT, adbPermission: 'pending' } }),
        reach: nothing,
        wait: waits(100 * SECOND, 'adb:expired'),
      },
    ],
  },
  'adb:noanswer': {
    shows: 'PC sem Resposta',
    tap: 'Tentar',
    ways: [{ how: 'the PC is off', given: adbAnswers(problem(503)), reach: asksAdb }],
  },
  'adb:unreachable': {
    shows: 'A TV está desligada ou em outra rede.',
    tap: 'Tentar',
    ways: [
      {
        how: 'the TV is off or moved to another network',
        given: adbAnswers(agentError('adb_unreachable')),
        reach: asksAdb,
      },
    ],
  },
  'adb:expired': {
    shows: 'Ninguém Aceitou',
    tap: 'Pedir',
    ways: [
      {
        how: 'the question left the TV',
        reach: async (tv) => {
          await tv.told({ adbPermission: 'pending' });
          await tv.told({ adbPermission: 'missing' });
        },
      },
    ],
  },
  'adb:failed': {
    shows: 'Falha ao Conectar',
    tap: 'Tentar',
    ways: [{ how: 'the API fails', given: adbAnswers(problem(500)), reach: asksAdb }],
  },
  'adb:noprompt': {
    shows: 'A TV não mostrou o pedido.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'the debugging of the TV is off',
        given: adbAnswers(agentError('adb_unauthorized'), {
          'GET /state': { ...HOT, adbPermission: 'missing' },
        }),
        reach: async (tv) => {
          await asksAdb(tv);
          await tv.pass(4 * SECOND);
        },
      },
    ],
  },
  'adb:refused': {
    shows: 'A TV recusou o UniOver.',
    tap: 'Tentar de Novo',
    ways: [
      {
        how: 'somebody refused on the TV',
        reach: async (tv) => {
          await tv.told({ adbPermission: 'pending' });
          await tv.told({ adbPermission: 'missing', adbPermissionReason: 'tv_refused' });
        },
      },
    ],
  },
  'adb:notfound': {
    shows: 'Outro aparelho respondeu no endereço da TV.',
    tap: 'É a mesma TV',
    ways: [
      {
        how: 'another device has the address of the TV',
        given: adbAnswers(agentError('adb_device_changed')),
        reach: asksAdb,
      },
    ],
  },
  'adb:confirmsame': {
    shows: 'Esta é a mesma TV?',
    tap: 'Sim, é a mesma',
    ways: [
      {
        how: 'the person says it is the same TV',
        given: adbAnswers(agentError('adb_device_changed')),
        reach: async (tv) => {
          await asksAdb(tv);
          await tv.tap('É a mesma TV');
        },
      },
    ],
  },
};

const STATES = Object.keys(TABLE) as FlowState[];
const WAYS = STATES.flatMap((state) =>
  TABLE[state].ways.map((way) => [`${state}: ${way.how}`, state, way] as const),
);
/** How long a state that waits for the person is watched. */
const REST_MS = 10 * 60 * SECOND;
/** A wait may end a little after its limit: the painting and the opening of the screen on the TV come before it. */
const SLACK_MS = 3 * SECOND;

function signIn(id: string, permissions: readonly string[] | null): void {
  TestBed.inject(SessionState).setUser({
    id,
    email: `${id}@example.com`,
    displayName: id,
    role: permissions ? 'guest' : 'owner',
    ...(permissions ? { permissions } : {}),
  });
}

describe('the flow of a TV: every state ends or has a way out', () => {
  let screen: Screen | null = null;
  let world: World | null = null;

  const open = async (way: Way): Promise<Screen> => {
    const given = new World();
    world = given;
    way.given?.(given);
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        { provide: HttpBackend, useValue: given },
        { provide: StreamService, useValue: { open: () => given.events.asObservable() } },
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
    expect(STATES.filter((state) => TABLE[state].ways.length === 0)).toEqual([
      'status:hibernating',
    ]);
  });

  it('gives a way out of every state in which nothing is awaited', () => {
    const stuck = STATES.filter((state) => {
      const { tap, leave, ways } = TABLE[state];
      return ways.some((way) => !way.wait && !way.tap && !tap && !leave);
    });
    expect(stuck).toEqual([]);
  });

  it('ends every wait where the person has something to tap', () => {
    const ends = WAYS.flatMap(([, , way]) => (way.wait ? [way.wait.then] : []));
    expect(ends.filter((state) => state !== 'closed' && !TABLE[state].tap)).toEqual([]);
  });

  it.each(WAYS)('%s', async (_name, state, way) => {
    const tv = await open(way);
    const row = TABLE[state];
    expect(tv.state()).toBe(state);
    expect(tv.text()).toContain(row.shows);

    if (way.wait) {
      let passed = 0;
      while (tv.state() === state && passed <= way.wait.ms + SLACK_MS) {
        await tv.pass(SECOND);
        passed += SECOND;
      }
      const { then } = way.wait;
      expect(then === 'closed' ? tv.state().split(':')[0] : tv.state(), `${passed} ms`).toBe(
        then === 'closed' ? 'status' : then,
      );
      // The limit is the one written here, not a shorter one.
      expect(passed).toBeGreaterThanOrEqual(way.wait.ms - SECOND);
      if (then !== 'closed') expect(tv.find(TABLE[then].tap!), TABLE[then].tap).not.toBeNull();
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

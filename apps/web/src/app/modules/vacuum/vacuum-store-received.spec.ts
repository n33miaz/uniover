import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { VacuumAvailability } from '../../core/modules/vacuum-availability';
import { SessionState } from '../../core/session/session-state';
import { createFakeVacuumPlugin, type FakeVacuumPlugin } from './fake-vacuum-plugin';
import { VacuumStore } from './vacuum-store';
import { FAMILIES, HOLDER, RECEIVED, ROBOT, robotControls } from './vacuum-test-kit';

const ROBOTS = '/api/v1/vacuum/robots';
const STATE = `${ROBOTS}/r9/state`;
const COMMANDS = `${ROBOTS}/r9/commands`;
const FAMILY = '/api/v1/identity/household';
const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };
const ENDED = 'Seu acesso acabou.';
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

/** The refusals at the end of an access: of an account that still has the module, and of one without anything of it. */
type Refusal = [body: object, options: { status: number; statusText: string }];
const NOT_FOUND: Refusal = [{ title: 'x' }, { status: 404, statusText: 'x' }];
const FORBIDDEN: Refusal = [
  { type: 'https://uniover.app/problems/forbidden' },
  { status: 403, statusText: 'x' },
];

describe('VacuumStore with a robot received from the family', () => {
  let app: FakeVacuumPlugin | null;
  let http: HttpTestingController;
  let store: VacuumStore;

  /** `phone`: the robots of the phone, or `null` in a browser. */
  async function open(phone: (typeof ROOM)[] | null, robots: object[] = [RECEIVED]) {
    app = phone && createFakeVacuumPlugin(...phone);
    app?.install();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionState).setUser({ id: 'a', email: 'a@example.com', displayName: 'A' });
    store = TestBed.inject(VacuumStore);
    await answer(store.open(), robots);
  }
  /** Answers a reading of everything; `state` is what the API says of each robot. */
  async function answer(
    reading: Promise<void>,
    robots: object[],
    state: readonly [object, object?] = [{ controls: robotControls() }],
  ) {
    await settle();
    http.expectOne(ROBOTS).flush({ robots });
    await settle();
    http.match(FAMILY).forEach((families) => families.flush(FAMILIES));
    http.match(STATE).forEach((read) => read.flush(...state));
    http
      .match(`${ROBOTS}/r1/state`)
      .forEach((read) => read.flush({ controls: robotControls({ battery: 11 }) }));
    await reading;
  }
  const press = async (id = 'r9') => {
    store.command(id, { control: 'locate' });
    await settle();
  };

  afterEach(() => {
    http.verify();
    app?.remove();
    localStorage.clear();
  });

  it.each([
    ['a browser', null],
    ['the app', []],
  ])('reads and commands it by the API, once for each press, in %s', async (_name, phone) => {
    await open(phone);
    expect(store.units()).toMatchObject([{ id: 'r9', way: 'pc', failure: null, received: true }]);
    await press();
    const sent = http.expectOne(COMMANDS);
    expect(sent.request.body).toEqual({ control: 'locate' });
    sent.flush({ outcome: 'done', controls: robotControls({ battery: 50 }) });
    await settle();
    expect(store.note()).toMatchObject({ kind: 'confirmed', unit: 'r9' });
    if (app) expect([app.state, app.command].map(({ mock }) => mock.calls)).toEqual([[], []]);
  });

  it('keeps the way of each one with an own robot beside it', async () => {
    await open([ROOM], [ROBOT, RECEIVED]);
    expect(store.units()).toMatchObject([
      { id: 'n1', phone: true, way: 'phone', received: false },
      { id: 'r9', phone: false, way: 'pc', received: true },
    ]);
    await press('n1');
    http.expectNone(`${ROBOTS}/r1/commands`);
    await press('r9');
    http.expectOne(COMMANDS).flush({ outcome: 'done', controls: robotControls() });
    await settle();
    expect(app!.command).toHaveBeenCalledExactlyOnceWith({ id: 'n1', control: 'locate' });
  });

  it('does not take the PC of the holder for one of an own robot', async () => {
    await open(null, [{ ...ROBOT, carriers: [] }, RECEIVED]);
    expect(store.units()).toMatchObject([
      { id: 'r1', failure: 'no_pc' },
      { id: 'r9', failure: null },
    ]);
  });

  it('tells until when it is received, and the name of the holder', async () => {
    const until = '2027-01-10T03:00:00Z';
    await open(null, [{ ...RECEIVED, until }]);
    expect(store.units()).toMatchObject([{ sharedBy: HOLDER, until }]);
    expect(store.holders()).toEqual({ [HOLDER]: 'Bia' });
  });

  it('asks for no family without a received robot', async () => {
    await open(null, [ROBOT]);
    expect(store.holders()).toEqual({});
  });

  it.each([
    ['agent_offline', 503, 'O PC está desligado. Ligue o PC e tente de novo.'],
    ['agent_outdated', 409, 'Atualize o UniOver no PC.'],
    ['busy', 409, 'O robô ainda está com outro pedido. Espere um pouco e tente de novo.'],
  ])('says what stopped a press after %s', async (code, status, text) => {
    await open([]);
    await press();
    http.expectOne(COMMANDS).flush({ type: 'x/vacuum-refused', code }, { status, statusText: 'x' });
    await settle();
    expect(store.note()).toMatchObject({ kind: 'failed', code, text });
    expect(app!.command).not.toHaveBeenCalled();
  });

  it.each<[string, Refusal]>([
    ['404', NOT_FOUND],
    ['403', FORBIDDEN],
  ])('a press or a reading answered with %s is the end of the access', async (_name, refusal) => {
    await open(null);
    await press();
    http.expectOne(COMMANDS).flush(...refusal);
    await settle();
    expect(store.note()).toMatchObject({ kind: 'failed', code: 'ended', text: ENDED });
    expect(store.units()).toMatchObject([{ controls: null, failure: 'ended' }]);

    await answer(store.again('r9'), [RECEIVED], refusal);
    expect(store.units()).toMatchObject([{ controls: null, failure: 'ended' }]);
  });

  it.each([
    ['the PC has no key', { type: 'x/vacuum-refused', code: 'unknown_robot' }, 409],
    ['the time of use is over', { type: 'https://uniover.app/problems/usage-time' }, 403],
  ])('is not the end when %s', async (_name, body, status) => {
    await open(null);
    await press();
    http.expectOne(COMMANDS).flush(body, { status, statusText: 'x' });
    await settle();
    expect(store.units()?.[0].failure).not.toBe('ended');
  });

  it('an own robot that is gone is not the end of an access', async () => {
    await open(null, [ROBOT]);
    await press('r1');
    http.expectOne(`${ROBOTS}/r1/commands`).flush(...NOT_FOUND);
    await settle();
    expect(store.units()).toMatchObject([{ failure: 'unknown_robot' }]);
  });

  it('hides the module when the list comes empty', async () => {
    await open(null);
    const availability = TestBed.inject(VacuumAvailability);
    expect(availability.available()).toBe(true);
    await answer(store.refresh(), []);
    expect([store.units(), availability.available()]).toEqual([[], false]);
  });

  it('hides the module when the account has nothing of it any more', async () => {
    await open(null);
    const reading = store.refresh();
    await settle();
    http.expectOne(ROBOTS).flush(...FORBIDDEN);
    await reading;
    expect([store.units(), store.failure()]).toEqual([[], null]);
    expect(TestBed.inject(VacuumAvailability).available()).toBe(false);
  });

  it('lets it go when the account was read again without the module', async () => {
    await open(null);
    TestBed.inject(SessionState).setUser({
      id: 'a',
      email: 'a@example.com',
      displayName: 'A',
      role: 'guest',
      permissions: ['module:tv'],
    });
    await store.refresh();
    expect(store.units()).toEqual([]);
  });

  it.each([
    ['the server does not answer', null, 503],
    ['the time of use is over', { type: 'https://uniover.app/problems/usage-time' }, 403],
  ])('keeps it when %s at the list', async (_name, body, status) => {
    await open(null);
    const reading = store.refresh();
    await settle();
    http.expectOne(ROBOTS).flush(body, { status, statusText: 'x' });
    await settle();
    http.expectOne(STATE).flush({ controls: robotControls() });
    await reading;
    expect(store.units()).toHaveLength(1);
  });
});

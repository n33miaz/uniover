import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { VacuumAvailability } from '../../core/modules/vacuum-availability';
import { SessionState } from '../../core/session/session-state';
import { createFakeVacuumPlugin, nativeError, type FakeVacuumPlugin } from './fake-vacuum-plugin';
import { VacuumStore } from './vacuum-store';
import { ROBOT, robotControls } from './vacuum-test-kit';

const ROBOTS = '/api/v1/vacuum/robots';
const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

describe('VacuumStore by the phone and by the PC', () => {
  let app: FakeVacuumPlugin | null;
  let http: HttpTestingController;
  let store: VacuumStore;

  function start(phone: boolean) {
    app = phone ? createFakeVacuumPlugin(ROOM) : null;
    app?.install();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionState).setUser({ id: 'a', email: 'a@example.com', displayName: 'A' });
    store = TestBed.inject(VacuumStore);
  }
  async function open(phone: boolean, robots: object[] | number, state?: object | string) {
    start(phone);
    if (typeof state === 'string') app?.state.mockRejectedValue(nativeError(state));
    const opening = store.open();
    await settle();
    const list = http.expectOne(ROBOTS);
    if (typeof robots === 'number') list.flush(null, { status: robots, statusText: 'x' });
    else list.flush({ robots });
    await settle();
    http.match(`${ROBOTS}/r1/state`).forEach((read) => read.flush({ controls: robotControls() }));
    await opening;
  }
  const press = async () => {
    store.command(store.units()![0].id, { control: 'locate' });
    await settle();
  };
  const sent = () => http.expectOne(`${ROBOTS}/r1/commands`);
  const refusal = (code: string) => ({ type: 'x/vacuum-refused', code });
  const refuse = (code: string, status = 409) =>
    sent().flush(refusal(code), { status, statusText: 'x' });

  afterEach(() => {
    http.verify();
    app?.remove();
    localStorage.clear();
  });

  it('joins the robot of the phone and of the account by the hash', async () => {
    await open(true, [ROBOT, { ...ROBOT, id: 'r2', name: 'Outro', hash: 'x', carriers: [] }]);
    expect(app!.accountHash).toHaveBeenCalledWith({ id: 'n1', account: 'a' });
    expect(store.units()?.map(({ id, name }) => [id, name])).toEqual([
      ['n1', 'Smart 700'],
      ['r2', 'Outro'],
    ]);
  });

  it('sends by the phone while it answers', async () => {
    await open(true, [ROBOT]);
    await press();
    expect(app!.command).toHaveBeenCalledTimes(1);
    http.expectNone(`${ROBOTS}/r1/commands`);
  });

  it('sends by the PC when the phone did not answer the reading', async () => {
    await open(true, [ROBOT], 'no_network');
    expect(store.units()?.[0].controls).not.toBeNull();
    await press();
    const request = sent();
    expect(request.request.body).toEqual({ control: 'locate' });
    request.flush({ outcome: 'done', controls: robotControls({ battery: 50 }) });
    await settle();
    expect(app!.command).not.toHaveBeenCalled();
    expect(store.note()).toMatchObject({ kind: 'confirmed' });
  });

  it('changes the way of the next press only, after a failure that sent nothing', async () => {
    await open(true, [ROBOT]);
    app!.command.mockRejectedValueOnce(nativeError('unreachable'));
    await press();
    http.expectNone(`${ROBOTS}/r1/commands`);
    expect(store.note()).toMatchObject({ kind: 'failed', code: 'unreachable' });
    await press();
    refuse('agent_offline', 503);
    await settle();
    expect(app!.command).toHaveBeenCalledTimes(1);
    await press();
    expect(app!.command).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['the answer', () => sent().flush({ outcome: 'uncertain' })],
    ['a lost connection', () => sent().error(new ProgressEvent('error'))],
  ])('sends nothing more after %s left the command uncertain', async (_name, answer) => {
    await open(false, [ROBOT]);
    store.command('r1', { control: 'locate' });
    store.command('r1', { control: 'dock' });
    await settle();
    answer();
    await settle();
    expect(store.note()).toMatchObject({ kind: 'failed', code: 'uncertain' });
    http.expectNone(`${ROBOTS}/r1/commands`);
  });

  it('does not ask a PC when none has the key, and does not blame one', async () => {
    await open(false, [{ ...ROBOT, carriers: [] }]);
    expect(store.units()?.[0].failure).toBe('no_pc');
  });

  it('reads a received robot, which has no hash and no carriers, by the PC of its holder', async () => {
    await open(false, [{ id: 'r1', name: 'Robô da Sala', owned: false }]);
    expect(store.units()).toMatchObject([{ id: 'r1', way: 'pc', failure: null }]);
  });

  it.each([404, 403, 503])('keeps the phone as it was when the API answers %i', async (status) => {
    await open(true, status);
    expect([store.failure(), store.units()?.length]).toEqual([null, 1]);
    await press();
    expect(app!.command).toHaveBeenCalledTimes(1);
  });

  it('tells where each robot is and which way brought what is shown', async () => {
    await open(true, [ROBOT, { ...ROBOT, id: 'r2', hash: 'x', carriers: [] }]);
    expect(store.units()).toMatchObject([
      { id: 'n1', phone: true, way: 'phone' },
      { id: 'r2', phone: false, way: 'pc', failure: 'no_pc' },
    ]);
  });

  it('tells the way of a state that the PC brought to a robot of this phone', async () => {
    await open(true, [ROBOT], 'no_network');
    expect(store.units()).toMatchObject([{ id: 'n1', phone: true, way: 'pc', failure: null }]);
  });

  it.each([
    'agent_offline',
    'agent_outdated',
    'agent_stalled',
    'agent_starting',
    'forbidden',
    'unknown_robot',
    'unreachable',
    'not_paired',
    'not_known',
  ])('drops the state after the PC way refused a command with %s', async (code) => {
    await open(false, [ROBOT]);
    await press();
    refuse(code);
    await settle();
    expect(store.units()).toMatchObject([{ controls: null, failure: code, way: 'pc' }]);
  });

  it.each(['busy', 'rate_limited', 'invalid', 'failed'])(
    'keeps the state after the PC way refused a command with %s',
    async (code) => {
      await open(false, [ROBOT]);
      await press();
      refuse(code);
      await settle();
      expect(store.units()?.[0]).toMatchObject({ failure: null });
      expect(store.units()?.[0].controls).not.toBeNull();
      expect(store.note()).toMatchObject({ kind: 'failed', code });
    },
  );

  it.each(['agent_timeout', 'agent_stopping', 'busy'])(
    'has no state after a reading by the PC that ended with %s',
    async (code) => {
      await open(false, [ROBOT]);
      const reading = store.read('r1');
      http.expectOne(`${ROBOTS}/r1/state`).flush(refusal(code), { status: 409, statusText: 'x' });
      await reading;
      expect(store.units()).toMatchObject([{ controls: null, failure: code, way: 'pc' }]);
    },
  );

  it('says what to do after a refusal by the PC with the words of the PC', async () => {
    await open(false, [ROBOT]);
    await press();
    refuse('not_known');
    await settle();
    expect(store.note()).toMatchObject({
      text: 'Este modelo ainda não funciona pelo PC. Use o app no celular.',
    });
  });

  it('only reads when the person asks again after an uncertain command', async () => {
    await open(false, [ROBOT]);
    await press();
    sent().flush({ outcome: 'uncertain' });
    await settle();
    const reading = store.again('r1');
    await settle();
    http.expectOne({ method: 'GET', url: ROBOTS }).flush({ robots: [ROBOT] });
    await settle();
    http
      .expectOne({ method: 'GET', url: `${ROBOTS}/r1/state` })
      .flush({ controls: robotControls({ battery: 40 }) });
    await reading;
    expect(store.note()).toBeNull();
    http.expectNone(`${ROBOTS}/r1/commands`);
  });

  it.each([
    ['an empty list', { robots: [] }, 200],
    ['a module that is off', null, 404],
  ])('has no robot in a browser after %s', async (_name, body, status) => {
    start(false);
    const opening = store.open();
    await settle();
    http.expectOne(ROBOTS).flush(body, { status, statusText: 'x' });
    await opening;
    expect([store.units(), store.failure()]).toEqual([[], null]);
    expect(TestBed.inject(VacuumAvailability).available()).toBe(false);
  });

  it('reads by the PC the robot that this phone forgot', async () => {
    await open(true, [ROBOT]);
    await store.forget('n1');
    http.expectOne(`${ROBOTS}/r1/state`).flush({ controls: robotControls() });
    await settle();
    expect(store.units()).toMatchObject([{ id: 'r1', phone: false, way: 'pc', failure: null }]);
  });

  describe('with a phone that did not reach its robot', () => {
    /** The list of the account is still on its way. */
    async function slow() {
      start(true);
      app!.state.mockRejectedValueOnce(nativeError('unreachable'));
      const opening = store.open();
      await settle();
      expect(store.units()).toMatchObject([{ failure: 'unreachable' }]);
      return { opening, list: http.expectOne(ROBOTS) };
    }

    it('sends the next press by the phone without waiting for the API', async () => {
      const { opening, list } = await slow();
      await press();
      expect(app!.command).toHaveBeenCalledTimes(1);
      expect(store.note()).toMatchObject({ kind: 'confirmed' });
      // The robot answered the phone meanwhile: the PC is not asked.
      list.flush({ robots: [ROBOT] });
      await opening;
      http.expectNone(`${ROBOTS}/r1/state`);
    });

    it('reads again by the phone without waiting for the API', async () => {
      const { opening, list } = await slow();
      const again = store.again('n1');
      await settle();
      expect(app!.state).toHaveBeenCalledTimes(2);
      expect(store.units()).toMatchObject([{ failure: null, way: 'phone' }]);
      list.flush({ robots: [] });
      http.expectOne(ROBOTS).flush({ robots: [] });
      await Promise.all([opening, again]);
    });

    it('forgets the robot without waiting for the API', async () => {
      const { opening, list } = await slow();
      expect(await store.forget('n1')).toBeNull();
      list.flush({ robots: [] });
      await opening;
      expect(store.units()).toEqual([]);
    });

    it('does not show an answer of the PC that is older than the one of the phone', async () => {
      const { opening, list } = await slow();
      list.flush({ robots: [ROBOT] });
      await settle();
      const old = http.expectOne(`${ROBOTS}/r1/state`);
      await store.read('n1');
      old.flush({ controls: robotControls({ battery: 11 }) });
      await opening;
      expect(store.units()).toMatchObject([{ way: 'phone' }]);
      await press();
      expect(app!.command).toHaveBeenCalledTimes(1);
    });
  });
});

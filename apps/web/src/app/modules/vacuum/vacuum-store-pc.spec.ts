import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { createFakeVacuumPlugin, nativeError, type FakeVacuumPlugin } from './fake-vacuum-plugin';
import { VacuumStore } from './vacuum-store';
import { robotControls } from './vacuum-test-kit';

const ROBOTS = '/api/v1/vacuum/robots';
const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };
const PC = { agentId: 'pc-sala', name: 'Sala', since: '2027-01-01T10:00:00Z', state: 'ready' };
const ROBOT = { id: 'r1', name: 'Robô da Sala', owned: true, hash: 'h-n1', carriers: [PC] };
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

describe('VacuumStore by the phone and by the PC', () => {
  let app: FakeVacuumPlugin | null;
  let http: HttpTestingController;
  let store: VacuumStore;

  async function open(phone: boolean, robots: object[] | number, state?: object | string) {
    app = phone ? createFakeVacuumPlugin(ROOM) : null;
    app?.install();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionState).setUser({ id: 'a', email: 'a@example.com', displayName: 'A' });
    store = TestBed.inject(VacuumStore);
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
  const refuse = (code: string, status = 409) =>
    sent().flush({ type: 'x/vacuum-refused', code }, { status, statusText: 'x' });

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

  it.each([404, 403, 503])('keeps the phone as it was when the API answers %i', async (status) => {
    await open(true, status);
    expect([store.failure(), store.units()?.length]).toEqual([null, 1]);
    await press();
    expect(app!.command).toHaveBeenCalledTimes(1);
  });
});

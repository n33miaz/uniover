import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { ClientTelemetry } from '../../core/telemetry/client-telemetry';
import { telemetryInterceptor } from '../../core/telemetry/telemetry.interceptor';
import type { UniOverVacuumPlugin } from '../../core/native/native-plugins';
import { createFakeVacuumPlugin, nativeError, type FakeVacuumPlugin } from './fake-vacuum-plugin';
import { VacuumPcAccess } from './vacuum-pc-access';

const ROBOTS = '/api/v1/vacuum/robots';
const PCS = '/api/v1/devices/agents/own';
const CARRIERS = `${ROBOTS}/r1/carriers`;
const KEY = `${CARRIERS}/pc-sala/key`;
const UNIT = { id: 'n1', name: 'Smart 700' };
const PC = { slug: 'pc-sala', name: 'Sala', connected: true };
const ROBOT = { id: 'r1', name: 'Smart 700', owned: true, hash: 'h-n1', carriers: [] as object[] };
const OFFER = { transferId: 't1', publicKey: 'ponto' };
const SINCE = '2027-01-02T10:00:00Z';
const SEALED = 'texto-selado-sintetico';
const carrier = (state: string, agentId = 'pc-sala', name = 'Sala') => ({
  agentId,
  name,
  since: SINCE,
  state,
});
const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

describe('VacuumPcAccess', () => {
  let app: FakeVacuumPlugin;
  let http: HttpTestingController;
  let access: VacuumPcAccess;
  const giveKey = vi.fn<Required<UniOverVacuumPlugin>['giveKey']>();
  const record = vi.fn();

  function start(phone: 'new' | 'old' | 'none' = 'new') {
    app = createFakeVacuumPlugin({ id: 'n1', family: 'tuya', name: 'Smart 700' });
    giveKey.mockReset().mockResolvedValue({ sealed: SEALED });
    record.mockReset();
    if (phone !== 'none') {
      app.install();
      const { UniOverVacuum } = (
        window as unknown as { Capacitor: { Plugins: { UniOverVacuum: object } } }
      ).Capacitor.Plugins;
      if (phone === 'new') {
        app.info.mockResolvedValue({ version: 3, needsPermission: false });
        Object.assign(UniOverVacuum, { giveKey });
      }
    }
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([telemetryInterceptor])),
        provideHttpClientTesting(),
        { provide: ClientTelemetry, useValue: { recordHttp: record } },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    TestBed.inject(SessionState).setUser({ id: 'a', email: 'a@example.com', displayName: 'A' });
    access = TestBed.inject(VacuumPcAccess);
  }

  /** Answers the two lists of a reading. */
  async function lists(carriers: object[] = [], pcs: object[] | number = [PC], robots?: object[]) {
    await settle();
    http.expectOne(ROBOTS).flush({ robots: robots ?? [{ ...ROBOT, carriers }] });
    const own = http.expectOne(PCS);
    if (typeof pcs === 'number') own.flush(null, { status: pcs, statusText: 'x' });
    else own.flush(pcs);
    await settle();
  }
  async function open(...answers: Parameters<typeof lists>) {
    void access.open(UNIT);
    await lists(...answers);
  }
  const one = async (method: string, url: string) => {
    await settle();
    return http.expectOne({ method, url });
  };
  const refused = (code: string, status = 409) =>
    [
      { type: 'x/vacuum-refused', code },
      { status, statusText: 'x' },
    ] as const;
  /** Up to the answer of the PC with its code. */
  async function begin() {
    void access.give('pc-sala');
    (await one('POST', ROBOTS)).flush(ROBOT);
    return one('POST', CARRIERS);
  }

  afterEach(() => {
    http.verify();
    app.remove();
    localStorage.clear();
    vi.useRealTimers();
  });

  it('lists the PCs of the account with what each one has of this robot', async () => {
    start();
    const pcs = ['ready', 'key_changed', 'removing', 'waiting', 'none'].map((slug) => ({
      slug,
      name: slug,
      connected: slug !== 'removing',
    }));
    await open(
      pcs.slice(0, 4).map(({ slug }) => carrier(slug, slug, slug)),
      pcs,
    );
    expect(app.accountHash).toHaveBeenCalledWith({ id: 'n1', account: 'a' });
    expect(access.list()).toEqual({
      give: 'here',
      pcs: [
        { slug: 'ready', name: 'ready', connected: true, state: 'ready', since: SINCE },
        {
          slug: 'key_changed',
          name: 'key_changed',
          connected: true,
          state: 'key_changed',
          since: SINCE,
        },
        { slug: 'removing', name: 'removing', connected: false, state: 'removing', since: SINCE },
        { slug: 'waiting', name: 'waiting', connected: true, state: 'none', since: SINCE },
        { slug: 'none', name: 'none', connected: true, state: 'none', since: null },
      ],
      forbidden: false,
    });
  });

  it('without the PC control still shows the PC that has the key', async () => {
    start();
    await open([carrier('ready')], 403);
    expect(access.list()).toMatchObject({
      forbidden: true,
      pcs: [{ slug: 'pc-sala', state: 'ready' }],
    });
  });

  it('tells when the lists did not come, and reads them again', async () => {
    start();
    void access.open(UNIT);
    await settle();
    http.expectOne(PCS).flush([PC]);
    http.expectOne(ROBOTS).error(new ProgressEvent('error'));
    await settle();
    expect(access.list()).toBeNull();
    expect(access.failure()).toEqual({ slug: null, code: 'no_server' });
    void access.read();
    await lists();
    expect(access.failure()).toBeNull();
    expect(access.list()?.pcs).toHaveLength(1);
  });

  it.each([
    ['an older app', 'old', 'update'],
    ['a browser', 'none', 'phone'],
  ] as const)('does not offer the key in %s', async (_name, phone, give) => {
    start(phone);
    void access.open(phone === 'none' ? { id: 'r1', name: 'Smart 700' } : UNIT);
    await lists([carrier('ready')]);
    expect(access.list()).toMatchObject({ give, pcs: [{ state: 'ready' }] });
    await access.give('pc-sala');
    http.expectNone({ method: 'POST' });
  });

  it('does not offer the key of a robot that is not in this phone', async () => {
    start();
    void access.open({ id: 'r1', name: 'Smart 700' });
    await lists([carrier('ready')]);
    expect(access.list()).toMatchObject({ give: 'phone', pcs: [{ state: 'ready' }] });
  });

  it('gives the key: the robot, the delivery, the code in the app, the sealed key and the list', async () => {
    start();
    await open([], [PC], []);
    void access.give('pc-sala');
    expect(access.task()).toEqual({ slug: 'pc-sala', step: 'asking' });
    const robot = await one('POST', ROBOTS);
    expect(robot.request.body).toEqual({ name: 'Smart 700', hash: 'h-n1' });
    let typed!: (answer: { sealed: string }) => void;
    giveKey.mockReturnValue(new Promise((resolve) => (typed = resolve)));
    robot.flush(ROBOT);
    const carriers = await one('POST', CARRIERS);
    expect(carriers.request.body).toEqual({ agentId: 'pc-sala' });
    carriers.flush(OFFER);
    await settle();
    expect(giveKey).toHaveBeenCalledExactlyOnceWith({
      id: 'n1',
      robotId: 'r1',
      agentId: 'pc-sala',
      ...OFFER,
    });
    expect(access.task()?.step).toBe('typing');
    typed({ sealed: SEALED });
    const key = await one('PUT', KEY);
    expect(access.task()?.step).toBe('sending');
    expect(key.request.body).toEqual({ transferId: 't1', sealed: SEALED });
    key.flush(null, { status: 204, statusText: 'x' });
    await lists([carrier('ready')]);
    expect(access.task()).toBeNull();
    expect(access.failure()).toBeNull();
    expect(access.list()?.pcs[0].state).toBe('ready');
  });

  it('has one delivery at a time', async () => {
    start();
    await open();
    const carriers = await begin();
    void access.give('pc-sala');
    void access.take('pc-sala');
    await settle();
    http.expectNone({ method: 'DELETE' });
    carriers.flush(...refused('agent_outdated'));
    await lists();
    expect(giveKey).not.toHaveBeenCalled();
    expect(access.failure()).toEqual({ slug: 'pc-sala', code: 'agent_outdated' });
  });

  it.each(['busy', 'not_paired', 'unreachable', 'agent_stalled', 'agent_timeout', 'uncertain'])(
    'tells that the PC refused the key with %s, and does not send it again',
    async (code) => {
      start();
      await open();
      (await begin()).flush(OFFER);
      (await one('PUT', KEY)).flush(...refused(code));
      await lists([carrier('waiting')]);
      expect(access.failure()).toEqual({ slug: 'pc-sala', code });
      expect(access.task()).toBeNull();
    },
  );

  it('a lost answer is no failure when the list says that the PC has the key', async () => {
    start();
    await open();
    (await begin()).flush(OFFER);
    (await one('PUT', KEY)).error(new ProgressEvent('error'));
    await lists([carrier('ready')]);
    expect(access.failure()).toBeNull();
  });

  it('a lost answer over an older key is still a failure', async () => {
    start();
    await open([carrier('ready')]);
    (await begin()).flush(OFFER);
    (await one('PUT', KEY)).error(new ProgressEvent('error'));
    await lists([carrier('ready')]);
    expect(access.failure()).toEqual({ slug: 'pc-sala', code: 'uncertain' });
  });

  it('who closed the window types the code of the same delivery, which the PC still shows', async () => {
    start();
    await open();
    giveKey.mockRejectedValueOnce(nativeError('cancelled'));
    (await begin()).flush(OFFER);
    await lists([carrier('waiting')]);
    expect(access.failure()).toEqual({ slug: 'pc-sala', code: 'cancelled' });

    (await begin()).flush(...refused('busy'));
    (await one('PUT', KEY)).flush(null, { status: 204, statusText: 'x' });
    await lists([carrier('ready')]);
    expect(giveKey).toHaveBeenCalledTimes(2);
    expect(giveKey.mock.calls[1]).toEqual(giveKey.mock.calls[0]);
  });

  it('after the time of the code the window that closed means that it expired', async () => {
    start();
    await open();
    const now = Date.now();
    giveKey.mockImplementationOnce(async () => {
      vi.spyOn(Date, 'now').mockReturnValue(now + 6 * 60_000);
      throw nativeError('cancelled');
    });
    (await begin()).flush(OFFER);
    await lists();
    vi.restoreAllMocks();
    expect(access.failure()?.code).toBe('expired');
  });

  it('closed before the code, it opens no window and sends nothing; opened again, it starts clean', async () => {
    start();
    await open();
    const carriers = await begin();
    access.leave();
    carriers.flush(OFFER);
    await settle();
    expect(giveKey).not.toHaveBeenCalled();
    await open([carrier('waiting')]);
    expect(access.task()).toBeNull();
    expect(access.failure()).toBeNull();
    expect(access.list()?.pcs[0].state).toBe('none');
  });

  it('another account sees nothing of the sheet of the one before', async () => {
    start();
    await open([carrier('ready')]);
    TestBed.inject(SessionState).setUser({ id: 'b', email: 'b@example.com', displayName: 'B' });
    expect(access.list()).toBeNull();
  });

  it('takes the key from the PC and reads the list again', async () => {
    start();
    await open([carrier('ready')]);
    void access.take('pc-sala');
    expect(access.task()).toEqual({ slug: 'pc-sala', step: 'taking' });
    (await one('DELETE', `${CARRIERS}/pc-sala`)).flush(null, { status: 204, statusText: 'x' });
    await lists([carrier('removing')], [{ ...PC, connected: false }]);
    expect(access.list()?.pcs[0].state).toBe('removing');
  });

  it('the sealed text is only in the body of its request', async () => {
    const said = ['log', 'info', 'warn', 'error', 'debug'].map((name) =>
      vi.spyOn(console, name as 'log').mockImplementation(() => undefined),
    );
    start();
    await open();
    (await begin()).flush(OFFER);
    const key = await one('PUT', KEY);
    const everywhere = () =>
      JSON.stringify([
        Object.values(access).map((kept) =>
          typeof kept === 'function' ? kept() : kept instanceof Map ? [...kept] : null,
        ),
        { ...localStorage },
        { ...sessionStorage },
        location.href,
        record.mock.calls,
        said.map((spy) => spy.mock.calls),
      ]);
    expect(key.request.body.sealed).toBe(SEALED);
    expect(key.request.urlWithParams).not.toContain(SEALED);
    expect(everywhere()).not.toContain(SEALED);
    key.flush(...refused('agent_timeout', 504));
    await lists([carrier('waiting')]);
    expect(record).toHaveBeenCalledOnce();
    expect(everywhere()).not.toContain(SEALED);
    vi.restoreAllMocks();
  });
});

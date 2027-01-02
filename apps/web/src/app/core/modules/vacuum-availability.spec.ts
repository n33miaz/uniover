import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../session/session-state';
import { VacuumAvailability } from './vacuum-availability';

const ROBOTS = '/api/v1/vacuum/robots';
const ROOM = { id: 'n1', family: 'tuya', name: 'Smart 700' };
const user = (id: string, role = 'owner', permissions: string[] = []) => ({
  id,
  email: `${id}@example.com`,
  displayName: id,
  role,
  permissions,
});

describe('who has a robot vacuum', () => {
  let http: HttpTestingController;
  const available = () => TestBed.inject(VacuumAvailability).available();
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

  const shown = () => {
    const { hasRobot, canConnect } = TestBed.inject(VacuumAvailability);
    return { robot: hasRobot(), connect: canConnect() };
  };

  /** The app of a phone with these robots; `null`: it refuses to tell them. */
  function installApp(units: readonly object[] | null) {
    const list = vi.fn(() => (units ? Promise.resolve({ units }) : Promise.reject(new Error())));
    (window as { Capacitor?: unknown }).Capacitor = {
      Plugins: { UniOverVacuum: { command: () => undefined, list } },
    };
    return list;
  }

  function open(who = user('conta-a')) {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    const session = TestBed.inject(SessionState);
    session.setToken(`h.${btoa(JSON.stringify({ sub: who.id }))}.s`, 600);
    session.setUser(who);
    available();
    TestBed.tick();
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => {
    http.verify();
    delete (window as { Capacitor?: unknown }).Capacitor;
    localStorage.clear();
  });

  it('is shown when the account has a robot, and asked once a day', async () => {
    open();
    expect(available()).toBe(false);
    http.expectOne(ROBOTS).flush({ robots: [{ id: 'r1' }] });
    await settle();
    expect(available()).toBe(true);
    open();
    http.expectNone(ROBOTS);
    expect(available()).toBe(true);
  });

  it('makes a second question wait for the one on its way', async () => {
    open();
    let answered = false;
    const second = TestBed.inject(VacuumAvailability)
      .ask()
      .then(() => (answered = true));
    await settle();
    expect(answered).toBe(false);
    http.expectOne(ROBOTS).flush({ robots: [{ id: 'r1' }] });
    await second;
    expect(available()).toBe(true);
  });

  it('is not shown without a robot nor with the module off', async () => {
    open();
    http.expectOne(ROBOTS).flush({ robots: [] });
    await settle();
    expect(available()).toBe(false);
    open();
    http.expectOne(ROBOTS).flush(null, { status: 404, statusText: 'x' });
    await settle();
    expect(available()).toBe(false);
  });

  it('asks nothing for an account without the permission', () => {
    const list = installApp([ROOM]);
    open(user('conta-b', 'guest', ['module:tv']));
    http.expectNone(ROBOTS);
    expect(list).not.toHaveBeenCalled();
  });

  it('offers no connection in a browser, which cannot connect a robot', async () => {
    open();
    http.expectOne(ROBOTS).flush({ robots: [] });
    await settle();
    expect(shown()).toEqual({ robot: false, connect: false });
  });

  describe('in the app', () => {
    it('shows nothing until both answers are in, and then only the way to connect', async () => {
      installApp([]);
      open();
      expect(shown()).toEqual({ robot: false, connect: false });
      await settle();
      expect(shown()).toEqual({ robot: false, connect: false });
      http.expectOne(ROBOTS).flush({ robots: [] });
      await settle();
      expect(shown()).toEqual({ robot: false, connect: true });
    });

    it('shows the robot of this phone without waiting for the API', async () => {
      installApp([ROOM]);
      open();
      await settle();
      expect(shown()).toEqual({ robot: true, connect: false });
      http.expectOne(ROBOTS).flush({ robots: [] });
      await settle();
      expect(shown()).toEqual({ robot: true, connect: false });
    });

    it('shows a robot of the account that this phone did not connect', async () => {
      installApp([]);
      open();
      http.expectOne(ROBOTS).flush({ robots: [{ id: 'r9', owned: false }] });
      await settle();
      expect(shown()).toEqual({ robot: true, connect: false });
    });

    it('knows the robot of this phone from the first moment of the next start', async () => {
      installApp([ROOM]);
      open();
      await settle();
      http.expectOne(ROBOTS).flush({ robots: [] });
      open();
      expect(shown()).toEqual({ robot: true, connect: false });
      http.expectOne(ROBOTS).flush({ robots: [] });
      await settle();
    });

    it('follows the robots that the page connects and forgets', async () => {
      installApp([]);
      open();
      http.expectOne(ROBOTS).flush({ robots: [] });
      await settle();
      TestBed.inject(VacuumAvailability).tellPhone(true);
      expect(shown()).toEqual({ robot: true, connect: false });
      TestBed.inject(VacuumAvailability).tellPhone(false);
      expect(shown()).toEqual({ robot: false, connect: true });
    });

    it.each([
      ['the API does not answer', [], 503],
      ['the module is off in the API', [], 404],
      ['the app does not tell its robots', null, 404],
    ])('still offers the connection when %s', async (_name, units, status) => {
      installApp(units);
      open();
      http.expectOne(ROBOTS).flush(null, { status, statusText: 'x' });
      await settle();
      expect(shown()).toEqual({ robot: false, connect: true });
    });
  });

  it('takes nothing from a phone whose app no longer controls robots', async () => {
    localStorage.setItem('uniover.vacuum-phone.v1', '1');
    open();
    http.expectOne(ROBOTS).flush({ robots: [] });
    await settle();
    expect(shown()).toEqual({ robot: false, connect: false });
  });
});

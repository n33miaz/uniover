import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../session/session-state';
import { VacuumAvailability } from './vacuum-availability';

const ROBOTS = '/api/v1/vacuum/robots';
const user = (id: string, role = 'owner', permissions: string[] = []) => ({
  id,
  email: `${id}@example.com`,
  displayName: id,
  role,
  permissions,
});

describe('the robot vacuum in a browser', () => {
  let http: HttpTestingController;
  const available = () => TestBed.inject(VacuumAvailability).available();
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve));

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

  it('asks nothing for an account without the permission, nor inside the app', () => {
    open(user('conta-b', 'guest', ['module:tv']));
    http.expectNone(ROBOTS);
    (window as { Capacitor?: unknown }).Capacitor = {
      Plugins: { UniOverVacuum: { command: () => undefined } },
    };
    open();
    http.expectNone(ROBOTS);
  });
});

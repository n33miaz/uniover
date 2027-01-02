import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../session/session-state';
import { ClimateAvailability } from './climate-availability';

const UNITS = '/api/v1/climate/units';
const user = (id: string) => ({ id, email: `${id}@example.com`, displayName: id, role: 'owner' });

describe('ClimateAvailability', () => {
  let http: HttpTestingController;

  /** The app opened again: same device, new page. */
  function open(account: string | null = 'conta-a'): ClimateAvailability {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    if (account) TestBed.inject(SessionState).setUser(user(account));
    return TestBed.inject(ClimateAvailability);
  }

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 9, 18, 9, 0));
    localStorage.clear();
  });
  afterEach(() => {
    http.verify();
    vi.useRealTimers();
    localStorage.clear();
  });

  it('is off until the API says otherwise', async () => {
    const climate = open();
    expect(climate.available()).toBe(false);
    const asked = climate.ask();
    http.expectOne(UNITS).flush({ connection: 'none', units: [] });
    await asked;
    expect(climate.available()).toBe(true);
  });

  it('asks once a day when the module is on, even after a new opening', async () => {
    const asked = open().ask();
    http.expectOne(UNITS).flush({ connection: 'none', units: [] });
    await asked;

    const again = open();
    await again.ask();
    http.expectNone(UNITS);
    expect(again.available()).toBe(true);

    vi.setSystemTime(new Date(2026, 9, 19, 9, 0));
    const nextDay = open();
    const askedAgain = nextDay.ask();
    // Yesterday's answer holds the card in place while today's is on its way.
    expect(nextDay.available()).toBe(true);
    http.expectOne(UNITS).flush(null, { status: 404, statusText: 'x' });
    await askedAgain;
    expect(nextDay.available()).toBe(false);
  });

  it('asks again about the air after a start that had found it off', async () => {
    const climate = open();
    const asked = climate.ask();
    http.expectOne(UNITS).flush(null, { status: 404, statusText: 'x' });
    await asked;
    // No other question while the app is running.
    await climate.ask();
    http.expectNone(UNITS);
    expect(climate.available()).toBe(false);

    const again = open();
    const askedAgain = again.ask();
    expect(again.available()).toBe(false);
    http.expectOne(UNITS).flush({ connection: 'none', units: [] });
    await askedAgain;
    expect(again.available()).toBe(true);
  });

  it('keeps no answer from a failure and asks again', async () => {
    const climate = open();
    const asked = climate.ask();
    http.expectOne(UNITS).flush(null, { status: 503, statusText: 'x' });
    await asked;
    expect(climate.available()).toBe(false);
    void climate.ask();
    http.expectOne(UNITS);
  });

  it('asks nothing without an account and sends one request for two questions at once', () => {
    void open(null).ask();
    http.expectNone(UNITS);
    const climate = open();
    void climate.ask();
    void climate.ask();
    http.expectOne(UNITS);
  });

  it('never gives the answer of one account to another', async () => {
    const climate = open();
    const asked = climate.ask();
    const request = http.expectOne(UNITS);
    TestBed.inject(SessionState).setUser(user('conta-b'));
    request.flush({ connection: 'none', units: [] });
    await asked;
    expect(climate.available()).toBe(false);
  });

  it('takes what the screen of the module found out', () => {
    const climate = open();
    climate.tell(true);
    expect(climate.available()).toBe(true);
    climate.tell(false);
    expect(climate.available()).toBe(false);
  });
});

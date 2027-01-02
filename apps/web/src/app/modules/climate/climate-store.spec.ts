import { provideHttpClient } from '@angular/common/http';
import {
  HttpTestingController,
  TestRequest,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthService } from '../../core/auth/auth.service';
import { SessionState } from '../../core/session/session-state';
import { ClimateStore, TARGET_DELAY_MS } from './climate-store';
import { NO_LIMITS, makeUnit } from './climate-test-kit';
import type { ClimateUnit } from './climate-types';

const UNITS = '/api/v1/climate/units';
const STATE = `${UNITS}/sala/state`;
const PROBLEM = 'https://uniover.app/problems/';

describe('ClimateStore', () => {
  let http: HttpTestingController;
  let store: ClimateStore;

  const settle = () => vi.advanceTimersByTimeAsync(0);
  const target = () => store.units()[0].state.target;

  async function read(units: readonly ClimateUnit[], connection = 'ok') {
    void store.refresh();
    http.expectOne(UNITS).flush({ connection, units });
    await settle();
  }

  async function fail(request: TestRequest, status: number, kind: string, headers = {}) {
    request.flush({ type: PROBLEM + kind }, { status, statusText: kind, headers });
    await settle();
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    TestBed.configureTestingModule({
      providers: [ClimateStore, provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
    store = TestBed.inject(ClimateStore);
    await read([makeUnit('sala'), makeUnit('quarto')]);
  });
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
    http.verify();
  });

  it('turns quick touches on the degrees into one request with the last value', async () => {
    store.setTarget('sala', 24);
    store.setTarget('sala', 25);
    store.setTarget('sala', 26);
    expect(target()).toBe(26);
    expect(store.note()?.kind).toBe('sending');
    await vi.advanceTimersByTimeAsync(TARGET_DELAY_MS);
    const request = http.expectOne(STATE);
    expect(request.request.body).toEqual({ target: 26 });
    request.flush(makeUnit('sala', { state: { target: 26 } }));
    await settle();
    expect(store.note()).toEqual({ kind: 'confirmed', unit: 'sala' });
    expect(target()).toBe(26);
  });

  it('sends what was chosen during a request afterwards, and never two at once', async () => {
    void store.change('sala', { mode: 'heat' });
    const first = http.expectOne(STATE);
    void store.change('sala', { fan: 'low' });
    store.setTarget('sala', 28);
    http.expectNone(STATE);
    first.flush(makeUnit('sala', { state: { mode: 'heat' } }));
    await settle();
    expect(target()).toBe(28);
    expect(store.note()?.kind).toBe('sending');
    await vi.advanceTimersByTimeAsync(TARGET_DELAY_MS);
    const second = http.expectOne(STATE);
    expect(second.request.body).toEqual({ fan: 'low', target: 28 });
    second.flush(makeUnit('sala', { state: { mode: 'heat', fan: 'low', target: 28 } }));
    await settle();
    expect(store.note()?.kind).toBe('confirmed');
  });

  it('shows what the unit answered, even when it is not what was asked', async () => {
    void store.change('sala', { target: 30 });
    http.expectOne(STATE).flush(makeUnit('sala', { state: { target: 27 } }));
    await settle();
    expect(target()).toBe(27);
  });

  it.each([
    [422, 'climate-not-supported', {}, 'Este ar não aceita esse ajuste.'],
    [
      429,
      'climate-busy',
      { 'Retry-After': '40' },
      'Muitos pedidos seguidos. Tente de novo em 40 segundos.',
    ],
    [502, 'climate-maker-failed', {}, 'A marca do ar não respondeu. Tente de novo.'],
    [409, 'climate-unit-offline', {}, 'Este ar está sem conexão.'],
    [500, 'other', {}, 'Não deu certo. Tente de novo.'],
  ])('goes back to the last read state on %i and says why', async (status, kind, headers, text) => {
    const done = store.change('sala', { target: 18 });
    expect(target()).toBe(18);
    await fail(http.expectOne(STATE), status, kind, headers);
    expect(await done).toBe(text);
    expect(target()).toBe(23);
    expect(store.note()).toEqual({ kind: 'failed', unit: 'sala', text, change: { target: 18 } });
    expect(store.units()[0].online).toBe(status !== 409);
  });

  it('drops what waited behind a request that failed', async () => {
    void store.change('sala', { mode: 'dry' });
    store.setTarget('sala', 20);
    await fail(http.expectOne(STATE), 502, 'climate-maker-failed');
    await vi.advanceTimersByTimeAsync(TARGET_DELAY_MS);
    http.expectNone(STATE);
    expect(target()).toBe(23);
  });

  it('sends no degrees to a unit without limits', async () => {
    await read([makeUnit('sala', { state: { mode: 'dry' }, can: NO_LIMITS })]);
    store.preview('sala', 20);
    store.setTarget('sala', 20);
    await vi.advanceTimersByTimeAsync(TARGET_DELAY_MS);
    http.expectNone(STATE);
    expect(target()).toBe(23);
    expect(store.note()).toBeNull();
  });

  it.each(['before', 'after'])(
    'drops the degrees chosen %s a change to a mode without limits',
    async (when) => {
      if (when === 'before') store.setTarget('sala', 20);
      void store.change('sala', { mode: 'dry' });
      if (when === 'after') store.setTarget('sala', 20);
      const request = http.expectOne(STATE);
      expect(request.request.body).toEqual({ mode: 'dry' });
      request.flush(makeUnit('sala', { state: { mode: 'dry' }, can: NO_LIMITS }));
      await vi.advanceTimersByTimeAsync(TARGET_DELAY_MS);
      http.expectNone(STATE);
      expect(target()).toBe(23);
      expect(store.note()).toEqual({ kind: 'confirmed', unit: 'sala' });
    },
  );

  it('sends the degrees that waited after the mode, inside its limits', async () => {
    store.setTarget('sala', 17);
    void store.change('sala', { mode: 'heat' });
    const mode = http.expectOne(STATE);
    expect(mode.request.body).toEqual({ mode: 'heat' });
    mode.flush(makeUnit('sala', { state: { mode: 'heat' }, can: { min: 20 } }));
    await settle();
    expect(target()).toBe(20);
    const degrees = http.expectOne(STATE);
    expect(degrees.request.body).toEqual({ target: 20 });
    degrees.flush(makeUnit('sala', { state: { mode: 'heat', target: 20 }, can: { min: 20 } }));
    await settle();
    expect(store.note()?.kind).toBe('confirmed');
  });

  it('drops the degrees that wait when the answer about the timer has no limits', async () => {
    store.setTarget('sala', 20);
    void store.schedule('sala', 30);
    http
      .expectOne(`${UNITS}/sala/off-timer`)
      .flush(makeUnit('sala', { state: { mode: 'dry', offInMinutes: 30 }, can: NO_LIMITS }));
    await vi.advanceTimersByTimeAsync(TARGET_DELAY_MS);
    http.expectNone(STATE);
    expect(target()).toBe(23);
  });

  it('shows the turning finger without sending, and holds what was waiting', async () => {
    store.setTarget('sala', 24);
    store.preview('sala', 26);
    await vi.advanceTimersByTimeAsync(TARGET_DELAY_MS * 2);
    http.expectNone(STATE);
    expect(target()).toBe(26);
    store.setTarget('sala', 27);
    await vi.advanceTimersByTimeAsync(TARGET_DELAY_MS);
    expect(http.expectOne(STATE).request.body).toEqual({ target: 27 });
  });

  it('sends at once what still waits when the screen goes away', () => {
    store.setTarget('sala', 25);
    store.flush();
    expect(http.expectOne(STATE).request.body).toEqual({ target: 25 });
  });

  it('ignores a reading that left before a command', async () => {
    void store.refresh();
    const stale = http.expectOne(UNITS);
    void store.change('sala', { target: 19 });
    http.expectOne(STATE).flush(makeUnit('sala', { state: { target: 19 } }));
    await settle();
    stale.flush({ connection: 'ok', units: [makeUnit('sala')] });
    await settle();
    expect(target()).toBe(19);
  });

  it('sets and cancels the off timer', async () => {
    const saved = store.schedule('sala', 30);
    const put = http.expectOne(`${UNITS}/sala/off-timer`);
    expect([put.request.method, put.request.body]).toEqual(['PUT', { minutes: 30 }]);
    put.flush(makeUnit('sala', { state: { offInMinutes: 30 } }));
    expect(await saved).toBeNull();
    expect(store.units()[0].state.offInMinutes).toBe(30);

    const cancelled = store.schedule('sala', null);
    const drop = http.expectOne(`${UNITS}/sala/off-timer`);
    expect(drop.request.method).toBe('DELETE');
    drop.flush(makeUnit('sala'));
    expect(await cancelled).toBeNull();
    expect(store.units()[0].state.offInMinutes).toBeNull();
  });

  it('knows that the module is off when the API answers 404', async () => {
    void store.refresh();
    await fail(http.expectOne(UNITS), 404, 'x');
    expect(store.gone()).toBe(true);
  });

  it('connects with the token and reads the units, and says when the token is refused', async () => {
    const refused = store.connect('synthetic-token', 'BR');
    const put = http.expectOne('/api/v1/climate/connection');
    expect(put.request.body).toEqual({ token: 'synthetic-token', country: 'BR' });
    await fail(put, 422, 'climate-token-refused');
    expect(await refused).toBe('A marca recusou este token. Confira se copiou tudo ou crie outro.');

    const accepted = store.connect('synthetic-token', 'BR');
    http.expectOne('/api/v1/climate/connection').flush(null, { status: 204, statusText: 'x' });
    await settle();
    http.expectOne(UNITS).flush({ connection: 'ok', units: [] });
    expect(await accepted).toBeNull();
    expect(store.units()).toEqual([]);
  });

  describe('when another account comes in place', () => {
    const FAMILY = '/api/v1/identity/household';
    const as = (id: string) =>
      TestBed.inject(SessionState).setUser({ id, email: '', displayName: id, role: 'owner' });
    const tokenOf = (id: string) => `x.${btoa(JSON.stringify({ sub: id }))}.x`;
    const nothingSent = () => http.expectNone(({ url }) => url.startsWith(UNITS));

    beforeEach(async () => {
      as('a');
      await read([makeUnit('sala'), makeUnit('quarto')]);
    });

    it.each<[string, () => unknown]>([
      ['the timer', () => undefined],
      ['what was waiting', () => store.flush()],
      ['a tap', () => store.change('sala', { power: false })],
      ['the degrees', () => store.setTarget('sala', 26)],
      ['an off timer', () => store.schedule('sala', 30)],
      ['turning all off', () => store.turnAllOff()],
    ])('sends nothing of the one before: %s', async (_, act) => {
      store.setTarget('sala', 25);
      // No effect has run yet: the check is made before every request.
      as('b');
      act();
      await vi.advanceTimersByTimeAsync(TARGET_DELAY_MS);
      nothingSent();
      expect(store.units()).toEqual([]);
      expect([store.connection(), store.note(), store.holders()]).toEqual([null, null, {}]);
    });

    it('forgets what it showed without waiting for a touch', () => {
      as('b');
      TestBed.tick();
      expect(store.units()).toEqual([]);
      expect(store.connection()).toBeNull();
    });

    it('ignores a reading and the names that come late', async () => {
      await read([makeUnit('sala', { sharedBy: 'x' })]);
      const names = http.expectOne(FAMILY);
      void store.refresh();
      const late = http.expectOne(UNITS);
      as('b');
      late.flush({ connection: 'ok', units: [makeUnit('sala')] });
      names.flush({ others: [{ members: [{ isOwner: true, userId: 'x', displayName: 'X' }] }] });
      await settle();
      expect(store.units()).toEqual([]);
      expect(store.holders()).toEqual({});
    });

    it.each([200, 502])('ignores the answer %i of a command of the one before', async (status) => {
      const sent = store.change('sala', { target: 26 });
      const late = http.expectOne(STATE);
      as('b');
      void store.refresh();
      const reading = http.expectOne(UNITS);
      if (status === 200) late.flush(makeUnit('sala', { state: { target: 26 } }));
      else late.flush({}, { status, statusText: 'x' });
      await settle();
      expect(await sent).toBeNull();
      // The end of that command does not make the new reading old.
      reading.flush({ connection: 'ok', units: [makeUnit('sala', { state: { target: 18 } })] });
      await settle();
      expect(target()).toBe(18);
      expect(store.note()).toBeNull();
    });

    it('ignores the answer about turning all off', async () => {
      const sent = store.turnAllOff();
      await settle();
      const late = http.expectOne(`${UNITS}/off`);
      as('b');
      late.flush({ units: [{ id: 'sala', result: 'failed' }] });
      await settle();
      expect(await sent).toBeNull();
      nothingSent();
      expect(store.note()).toBeNull();
    });

    it('sends nothing when the renewal of the token brings the other account', async () => {
      const session = TestBed.inject(SessionState);
      session.setToken(tokenOf('a'), 1);
      const renewal = vi
        .spyOn(TestBed.inject(AuthService), 'accessToken')
        .mockImplementation(async () => {
          session.setToken(tokenOf('b'), 900);
          return session.bearer();
        });
      void store.change('sala', { power: false });
      await settle();
      expect(renewal).toHaveBeenCalledOnce();
      nothingSent();
      expect(store.units()).toEqual([]);
    });

    it('sends the command after a renewal that keeps the account', async () => {
      const session = TestBed.inject(SessionState);
      session.setToken(tokenOf('a'), 1);
      vi.spyOn(TestBed.inject(AuthService), 'accessToken').mockImplementation(async () => {
        session.setToken(tokenOf('a'), 900);
        return session.bearer();
      });
      void store.change('sala', { power: false });
      await settle();
      http.expectOne(STATE).flush(makeUnit('sala', { state: { power: false } }));
      await settle();
      expect(store.units()[0].state.power).toBe(false);
    });
  });
});

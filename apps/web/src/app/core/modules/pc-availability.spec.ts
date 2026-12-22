import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../session/session-state';
import { PC_STATUS_PATH, PcAvailability, parsePcStatus } from './pc-availability';

describe('parsePcStatus', () => {
  it('reads the name of the PC and the list of PCs, and drops what is not one', () => {
    const base = { available: true, online: true, apps: [] };
    const read = parsePcStatus({
      ...base,
      name: ' Notebook ',
      pcs: [{ name: 'Notebook', online: true, current: true }, { name: '' }, null, 7],
    });
    expect(read?.name).toBe('Notebook');
    expect(read?.pcs).toEqual([{ name: 'Notebook', online: true, current: true }]);
    expect(parsePcStatus({ ...base, name: 3, pcs: 'x' })).not.toHaveProperty('name');
  });

  it('reads the id of the PC in use, and leaves it out when an older API does not send it', () => {
    const base = { available: true, online: true, apps: [] };
    expect(parsePcStatus({ ...base, agentId: 'pc-a' })?.agentId).toBe('pc-a');
    expect(parsePcStatus(base)).not.toHaveProperty('agentId');
    expect(parsePcStatus({ ...base, agentId: null })).not.toHaveProperty('agentId');
  });

  it('reads the names of the home PCs on the same network, and drops what is not one', () => {
    const base = { available: false, online: false, apps: [] };
    const read = parsePcStatus({
      ...base,
      nearby: [{ name: ' PC da sala ' }, { name: '' }, null, 7],
    });
    expect(read?.nearby).toEqual(['PC da sala']);
    expect(parsePcStatus({ ...base, nearby: null })).not.toHaveProperty('nearby');
    expect(parsePcStatus(base)).not.toHaveProperty('nearby');
  });

  it('reads a well-formed answer', () => {
    expect(
      parsePcStatus({ available: true, online: false, apps: [{ id: 'notas', label: 'Notas' }] }),
    ).toEqual({
      available: true,
      online: false,
      apps: [{ id: 'notas', label: 'Notas' }],
      capabilities: [],
      volume: null,
    });
  });

  it('reads the volume the agent announced, and nothing else counts as a reading', () => {
    const read = (volume: unknown) =>
      parsePcStatus({ available: true, online: true, apps: [], volume })?.volume;
    expect(read({ level: 40, muted: false })).toEqual({ level: 40, muted: false });
    expect(read({ level: 0, muted: true })).toEqual({ level: 0, muted: true });
    expect(read({ level: 100, muted: false })).toEqual({ level: 100, muted: false });
    // sem leitura, ou uma leitura que não é um nível de 0 a 100 e um mudo: nunca um número inventado
    expect(read(null)).toBeNull();
    expect(read(undefined)).toBeNull();
    expect(read('40')).toBeNull();
    expect(read({ level: 101, muted: false })).toBeNull();
    expect(read({ level: -1, muted: false })).toBeNull();
    expect(read({ level: 40.5, muted: false })).toBeNull();
    expect(read({ level: '40', muted: false })).toBeNull();
    expect(read({ level: 40 })).toBeNull();
    expect(read({ level: 40, muted: 'no' })).toBeNull();
  });

  it('reads the countdown that did not end as asked, and nothing malformed counts', () => {
    const read = (power: unknown) =>
      parsePcStatus({ available: true, online: true, apps: [], power })?.power;
    const at = '2026-11-21T14:00:00Z';
    const countdownId = '0192f1e4-0000-7000-8000-0000000000a1';
    expect(read({ countdownId, action: 'RESTART', outcome: 'lost', at })).toEqual({
      countdownId,
      action: 'RESTART',
      outcome: 'lost',
      at,
    });
    expect(read({ countdownId, action: 'SHUTDOWN', outcome: 'refused', at })?.outcome).toBe(
      'refused',
    );
    expect(read({ countdownId, action: 'SHUTDOWN', outcome: 'cancelled', at })?.outcome).toBe(
      'cancelled',
    );
    expect(read(null)).toBeUndefined();
    expect(read({ action: 'SHUTDOWN', outcome: 'lost', at })).toBeUndefined();
    expect(read({ countdownId, action: 'SLEEP', outcome: 'lost', at })).toBeUndefined();
    expect(read({ countdownId, action: 'SHUTDOWN', outcome: 'done', at })).toBeUndefined();
    expect(read({ countdownId, action: 'SHUTDOWN', outcome: 'lost' })).toBeUndefined();
    expect(read({ countdownId, action: 'SHUTDOWN', outcome: 'lost', at: '' })).toBeUndefined();
  });

  it('reads the optional capabilities of the agent, ignoring anything that is not text', () => {
    const status = parsePcStatus({
      available: true,
      online: true,
      apps: [],
      capabilities: ['pc.key.v2', 5, null, 'pc.other'],
    });
    expect(status?.capabilities).toEqual(['pc.key.v2', 'pc.other']);
  });

  it('an API from before the capabilities, or a malformed list, means the PC declared none', () => {
    expect(parsePcStatus({ available: true, online: true, apps: [] })?.capabilities).toEqual([]);
    expect(
      parsePcStatus({ available: true, online: true, apps: [], capabilities: 'pc.key.v2' })
        ?.capabilities,
    ).toEqual([]);
  });

  it('never invents a computer from a malformed body', () => {
    expect(parsePcStatus(null)).toBeNull();
    expect(parsePcStatus('x')).toBeNull();
    expect(parsePcStatus({ available: 'yes', online: true })).toBeNull();
    expect(parsePcStatus({ available: true })).toBeNull();
  });

  it('drops favorites that are not an id with a label', () => {
    const status = parsePcStatus({
      available: true,
      online: true,
      apps: [{ id: 'ok', label: 'Ok' }, { id: 5, label: 'x' }, null, { label: 'sem id' }],
    });
    expect(status?.apps).toEqual([{ id: 'ok', label: 'Ok' }]);
  });
});

describe('PcAvailability', () => {
  let http: HttpTestingController;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    http = TestBed.inject(HttpTestingController);
  });
  afterEach(() => {
    http.verify();
    localStorage.clear();
  });

  it('states nothing before the first answer: the card stays as planned', () => {
    const availability = TestBed.inject(PcAvailability);
    expect(availability.status()).toBeNull();
    expect(availability.available()).toBe(false);
    expect(availability.apps()).toEqual([]);
  });

  it('reads the status from the API', async () => {
    const availability = TestBed.inject(PcAvailability);
    const refreshed = availability.refresh();
    http.expectOne(PC_STATUS_PATH).flush({ available: true, online: true, apps: [] });
    expect(await refreshed).toBe(true);
    expect(availability.available()).toBe(true);
    expect(availability.online()).toBe(true);
  });

  it('keeps the previous state when the API does not answer', async () => {
    const availability = TestBed.inject(PcAvailability);
    const first = availability.refresh();
    http.expectOne(PC_STATUS_PATH).flush({ available: true, online: false, apps: [] });
    await first;

    const second = availability.refresh();
    http.expectOne(PC_STATUS_PATH).flush({}, { status: 503, statusText: 'x' });
    expect(await second).toBe(false);
    expect(availability.available()).toBe(true);
  });

  it('a body in an unexpected format counts as no answer', async () => {
    const availability = TestBed.inject(PcAvailability);
    const refreshed = availability.refresh();
    http.expectOne(PC_STATUS_PATH).flush({ nope: true });
    expect(await refreshed).toBe(false);
    expect(availability.status()).toBeNull();
  });

  function signIn(id: string) {
    TestBed.inject(SessionState).setUser({
      id,
      email: `${id}@exemplo.com`,
      displayName: id,
      role: 'owner',
    });
  }

  it('an answer that left one account and arrives after the tab switched to another is discarded', async () => {
    const availability = TestBed.inject(PcAvailability);
    signIn('conta-a');
    TestBed.tick();
    const refreshed = availability.refresh();
    const pending = http.expectOne(PC_STATUS_PATH);

    signIn('conta-b');
    TestBed.tick();
    pending.flush({ available: true, online: true, apps: [{ id: 'segredo-de-a', label: 'Do A' }] });

    expect(await refreshed).toBe(false);
    expect(availability.status()).toBeNull();
    expect(availability.apps()).toEqual([]);
  });

  it('an answer for the same account is still applied', async () => {
    const availability = TestBed.inject(PcAvailability);
    signIn('conta-a');
    const refreshed = availability.refresh();
    http.expectOne(PC_STATUS_PATH).flush({ available: true, online: false, apps: [] });
    expect(await refreshed).toBe(true);
    expect(availability.available()).toBe(true);
  });

  it('works where no HTTP client was provided (nothing breaks, nothing is claimed)', async () => {
    TestBed.resetTestingModule();
    const availability = TestBed.inject(PcAvailability);
    expect(await availability.refresh()).toBe(false);
    expect(availability.available()).toBe(false);
  });
});

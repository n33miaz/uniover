import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { PcChoice } from '../direct/pc-choice';
import { SessionState } from '../session/session-state';
import { PC_STATUS_PATH, PcAvailability, parsePcStatus } from './pc-availability';

describe('parsePcStatus', () => {
  it.each(['pin', 'password', 'usb'])('reads that the PC asks for a %s to start', (protector) => {
    const body = { available: true, online: false, startupProtector: protector };
    expect(parsePcStatus(body)?.startupProtector).toBe(protector);
  });

  it.each(['none', 'unknown', null, 7, undefined])(
    'has nothing to say about the start for %s',
    (startupProtector) => {
      const read = parsePcStatus({ available: true, online: true, startupProtector });
      expect(read).not.toBeNull();
      expect(read).not.toHaveProperty('startupProtector');
    },
  );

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

  it('reads the id of each PC, and leaves it out when an older API does not send it', () => {
    const pc = { name: 'Desk', online: true, current: true };
    const read = parsePcStatus({
      available: true,
      online: true,
      pcs: [{ ...pc, agentId: 'pc-desk' }, pc],
    });
    expect(read?.pcs).toEqual([{ ...pc, id: 'pc-desk' }, pc]);
  });

  it('reads whose each PC is and what its owner allows on it', () => {
    const pc = { name: 'Desk', online: true, current: true };
    const read = parsePcStatus({
      available: true,
      online: true,
      pcs: [
        { ...pc, shared: true, scopes: ['control', 7] },
        { ...pc, shared: 'yes', scopes: 'power' },
      ],
    });
    expect(read?.pcs).toEqual([{ ...pc, shared: true, scopes: ['control'] }, pc]);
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

  describe('with two reads on their way', () => {
    const online = (level: number) => ({
      available: true,
      online: true,
      apps: [],
      volume: { level, muted: false },
    });

    function twoReads() {
      const availability = TestBed.inject(PcAvailability);
      const reads = [availability.refresh(), availability.refresh()];
      const [older, newer] = http.match(PC_STATUS_PATH);
      return { availability, reads, older: older!, newer: newer! };
    }

    it('a status read that answers after a newer one is dropped', async () => {
      const { availability, reads, older, newer } = twoReads();
      newer.flush(online(80));
      await reads[1];
      older.flush(online(30));
      expect(await reads[0]).toBe(true);
      expect(availability.volume()?.level).toBe(80);
    });

    it('answers in order are both applied', async () => {
      const { availability, reads, older, newer } = twoReads();
      older.flush(online(30));
      await reads[0];
      expect(availability.volume()?.level).toBe(30);
      newer.flush(online(80));
      await reads[1];
      expect(availability.volume()?.level).toBe(80);
    });

    it('the older answer counts when the newer read failed', async () => {
      const { availability, reads, older, newer } = twoReads();
      newer.flush({}, { status: 503, statusText: 'x' });
      expect(await reads[1]).toBe(false);
      older.flush(online(30));
      expect(await reads[0]).toBe(true);
      expect(availability.volume()?.level).toBe(30);
    });
  });

  describe('with two PCs', () => {
    const DESK = { id: 'pc-desk', name: 'Desk' };
    const NOTEBOOK = { id: 'pc-notebook', name: 'Notebook' };
    const pcs = [
      { agentId: DESK.id, name: DESK.name, online: true, current: true },
      { agentId: NOTEBOOK.id, name: NOTEBOOK.name, online: true, current: false },
    ];
    const answer = (pc: { id: string; name: string }, online = true) => ({
      available: true,
      online,
      apps: [],
      agentId: pc.id,
      name: pc.name,
      pcs,
    });
    const asked = (pcId: string | null) =>
      http.expectOne(
        (request) => request.url === PC_STATUS_PATH && request.params.get('pcId') === pcId,
      );
    const missing = { status: 404, statusText: 'Not Found' };
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    async function onDesk() {
      signIn('conta-a');
      const availability = TestBed.inject(PcAvailability);
      const first = availability.refresh();
      asked(null).flush(answer(DESK));
      await first;
      return { availability, choice: TestBed.inject(PcChoice) };
    }

    async function onNotebook() {
      const context = await onDesk();
      const used = context.availability.use(NOTEBOOK);
      asked(NOTEBOOK.id).flush(answer(NOTEBOOK));
      await used;
      return context;
    }

    it('a change of PC drops the state at once and asks about the new one', async () => {
      const { availability } = await onDesk();
      expect(availability.inUse()).toBe(DESK.id);
      const used = availability.use(NOTEBOOK);
      expect(availability.status()).toBeNull();
      expect(availability.inUse()).toBe(NOTEBOOK.id);
      asked(NOTEBOOK.id).flush(answer(NOTEBOOK));
      expect(await used).toBe(true);
      expect(availability.status()?.name).toBe('Notebook');
    });

    it('an answer about the previous PC that arrives after the change is discarded', async () => {
      const { availability } = await onDesk();
      const late = availability.refresh();
      const pending = asked(null);
      const used = availability.use(NOTEBOOK);
      pending.flush(answer(DESK));
      expect(await late).toBe(false);
      expect(availability.status()).toBeNull();
      asked(NOTEBOOK.id).flush(answer(NOTEBOOK));
      await used;
      expect(availability.status()?.agentId).toBe(NOTEBOOK.id);
    });

    it('asks nothing about the new PC before the previous one was let go', async () => {
      const { availability, choice } = await onDesk();
      let release: () => void = () => undefined;
      choice.onLeave(() => new Promise<void>((resolve) => (release = resolve)));
      const used = availability.use(NOTEBOOK);
      await settle();
      http.expectNone((request) => request.url === PC_STATUS_PATH);
      release();
      await settle();
      asked(NOTEBOOK.id).flush(answer(NOTEBOOK));
      expect(await used).toBe(true);
    });

    it('choosing the PC already in use keeps the state and interrupts nothing', async () => {
      const { availability, choice } = await onDesk();
      const left = vi.fn();
      choice.onLeave(left);
      const used = availability.use(DESK);
      expect(availability.online()).toBe(true);
      asked(DESK.id).flush(answer({ ...DESK, name: 'Renamed' }));
      await used;
      expect(left).not.toHaveBeenCalled();
      expect(choice.current()).toEqual({ ...DESK, name: 'Renamed' });
    });

    it('never moves to another PC by itself when the chosen one is off', async () => {
      const { availability, choice } = await onNotebook();
      const off = availability.refresh();
      asked(NOTEBOOK.id).flush(answer(NOTEBOOK, false));
      await off;
      expect(availability.online()).toBe(false);
      expect(availability.status()?.pcs).toHaveLength(2);
      expect(choice.id()).toBe(NOTEBOOK.id);
    });

    it('a chosen PC with the control switched off is a PC that is off, with the others to pick', async () => {
      const { availability } = await onNotebook();
      const off = availability.refresh();
      asked(NOTEBOOK.id).flush({ available: false, online: false, apps: [], pcs: [pcs[0]] });
      await off;
      expect(availability.status()).toMatchObject({
        available: true,
        online: false,
        agentId: NOTEBOOK.id,
        name: 'Notebook',
        pcs: [{ id: DESK.id }],
      });
    });

    it('the state of another PC never counts as the state of the chosen one', async () => {
      const { availability } = await onNotebook();
      const wrong = availability.refresh();
      asked(NOTEBOOK.id).flush(answer(DESK));
      await wrong;
      expect(availability.online()).toBe(false);
      expect(availability.status()?.agentId).toBe(NOTEBOOK.id);
    });

    it('forgets a chosen PC that was removed and goes back to the default', async () => {
      const { availability, choice } = await onNotebook();
      const refreshed = availability.refresh();
      asked(NOTEBOOK.id).flush({}, missing);
      await settle();
      asked(null).flush({ ...answer(DESK), pcs: [pcs[0]] });
      expect(await refreshed).toBe(true);
      expect(choice.id()).toBeNull();
      expect(choice.removed()).toEqual(NOTEBOOK);
      expect(availability.status()?.agentId).toBe(DESK.id);
    });

    it('keeps the choice after a 404 that the list of PCs does not confirm', async () => {
      const { availability, choice } = await onNotebook();
      const listed = availability.refresh();
      asked(NOTEBOOK.id).flush({}, missing);
      await settle();
      asked(null).flush(answer(DESK));
      expect(await listed).toBe(false);

      const silent = availability.refresh();
      asked(NOTEBOOK.id).flush({}, missing);
      await settle();
      asked(null).flush({}, { status: 503, statusText: 'x' });
      expect(await silent).toBe(false);

      expect(choice.id()).toBe(NOTEBOOK.id);
      expect(choice.removed()).toBeNull();
      expect(availability.status()?.agentId).toBe(NOTEBOOK.id);
    });
  });

  it('works where no HTTP client was provided (nothing breaks, nothing is claimed)', async () => {
    TestBed.resetTestingModule();
    const availability = TestBed.inject(PcAvailability);
    expect(await availability.refresh()).toBe(false);
    expect(availability.available()).toBe(false);
  });
});

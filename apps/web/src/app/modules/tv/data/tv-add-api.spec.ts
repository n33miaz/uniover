import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TV_ADD_DEADLINES_MS, TvAddApi } from './tv-add-api';

describe('TvAddApi', () => {
  let api: TvAddApi;
  let http: HttpTestingController;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    api = TestBed.inject(TvAddApi);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    localStorage.clear();
    http.verify();
  });

  it('reads the PCs from the config, using the slug when a PC has no name', async () => {
    const result = api.pcs();
    http.expectOne('/api/v1/tv/config').flush({
      agents: [
        { slug: 'pc-casa', name: 'pc-de-casa', online: true },
        { slug: 'pc-sala', online: 'yes' },
        { name: 'sem-slug', online: true },
      ],
    });
    expect(await result).toEqual([
      { slug: 'pc-casa', name: 'pc-de-casa', online: true },
      { slug: 'pc-sala', name: 'pc-sala', online: false },
    ]);
  });

  it('reads only the own PCs of another account, each with the TV it drives or none', async () => {
    TestBed.inject(SessionState).setUser({
      id: 'ana',
      email: 'ana@example.com',
      displayName: 'Ana',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const result = api.pcs();
    http.expectOne('/api/v1/tv/config/agent').flush({
      agents: [
        { slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId: 'tv-ana' },
        { slug: 'pc-novo', name: 'pc-novo', online: true, tvId: null },
      ],
    });
    expect(await result).toEqual([
      { slug: 'pc-ana', name: 'pc-da-ana', online: true, tvId: 'tv-ana' },
      { slug: 'pc-novo', name: 'pc-novo', online: true, tvId: null },
    ]);
  });

  it('reads which PCs were shared with the account and which of those are in use', async () => {
    TestBed.inject(SessionState).setUser({
      id: 'ana',
      email: 'ana@example.com',
      displayName: 'Ana',
      role: 'guest',
      permissions: ['module:tv'],
    });
    const result = api.pcs();
    const base = { online: true, tvId: null };
    http.expectOne('/api/v1/tv/config/agent').flush({
      agents: [
        { ...base, slug: 'own', name: 'own', shared: false, inUse: true },
        { ...base, slug: 'free', name: 'free', shared: true, inUse: false },
        { ...base, slug: 'used', name: 'used', shared: true, inUse: true },
        { ...base, slug: 'odd', name: 'odd', shared: 'yes', inUse: 1 },
      ],
    });
    expect(await result).toEqual([
      { ...base, slug: 'own', name: 'own' },
      { ...base, slug: 'free', name: 'free', shared: true, inUse: false },
      { ...base, slug: 'used', name: 'used', shared: true, inUse: true },
      { ...base, slug: 'odd', name: 'odd' },
    ]);
  });

  it('reads the PCs that may get a permission by the route of any account, also for the administrator', async () => {
    TestBed.inject(SessionState).setUser({
      id: 'dono',
      email: 'dono@example.com',
      displayName: 'Dono',
      role: 'owner',
    });
    const result = api.reachablePcs();
    const shared = { slug: 'pc-dado', name: 'dado', online: true, tvId: null, shared: true };
    http.expectOne('/api/v1/tv/config/agent').flush({ agents: [{ ...shared, inUse: true }] });
    expect(await result).toEqual([{ ...shared, inUse: true }]);
  });

  describe('a TV of this phone', () => {
    const TV = { name: 'Sala', family: 'android', deviceHash: 'a'.repeat(64) } as const;
    const problem = (kind: string, more: object = {}) => ({
      type: `https://uniover.app/problems/${kind}`,
      ...more,
    });

    it('goes to the account with nothing else about it', async () => {
      const result = api.register(TV);
      const request = http.expectOne('/api/v1/tv/tvs?followsJoined=true');
      expect(request.request.method).toBe('POST');
      expect(request.request.body).toEqual(TV);
      request.flush({ id: 'sala', name: 'Sala', kind: 'android', appOnly: true, capabilities: [] });
      expect(await result).toMatchObject({
        outcome: 'added',
        tv: { id: 'sala', kind: 'android', appOnly: true, agentSlug: null },
      });
    });

    it.each([
      [409, problem('tv-already-registered', { tvId: 'casa' }), { outcome: 'known', tvId: 'casa' }],
      [409, problem('tv-too-many'), { outcome: 'refused' }],
      [400, problem('validation'), { outcome: 'refused' }],
      [401, problem('session'), { outcome: 'later' }],
      [429, problem('rate-limited'), { outcome: 'later' }],
      [503, problem('tv-access-not-ready'), { outcome: 'later' }],
      [0, null, { outcome: 'later' }],
    ])('says how it ended: %i %o', async (status, body, expected) => {
      const result = api.register(TV);
      const request = http.expectOne('/api/v1/tv/tvs?followsJoined=true');
      if (status === 0) request.error(new ProgressEvent('error'));
      else request.flush(body, { status, statusText: 'x' });
      expect(await result).toEqual(expected);
    });
  });

  describe('deadlines', () => {
    afterEach(() => vi.useRealTimers());

    it('gives up on a scan that gets no answer, so the radar never spins forever', async () => {
      vi.useFakeTimers();
      const result = api.scan('pc-casa');
      const settled = result.then(
        () => 'answered',
        () => 'gave up',
      );
      const request = http.expectOne((req) => req.url === '/api/v1/tv/tvs/nearby');
      await vi.advanceTimersByTimeAsync(TV_ADD_DEADLINES_MS.scan - 1);
      expect(request.cancelled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await settled).toBe('gave up');
      expect(request.cancelled).toBe(true);
    });

    it('cancels a scan at a shorter deadline when the caller gives one', async () => {
      vi.useFakeTimers();
      const settled = api.scan('pc-casa', 6_000).then(
        () => 'answered',
        () => 'gave up',
      );
      const request = http.expectOne((req) => req.url === '/api/v1/tv/tvs/nearby');
      await vi.advanceTimersByTimeAsync(5_999);
      expect(request.cancelled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await settled).toBe('gave up');
      expect(request.cancelled).toBe(true);
    });

    it('waits longer for a scan than the API does, so a late PC answer still arrives', () => {
      // The API waits 30 s for the PC plus 2 s for the list.
      expect(TV_ADD_DEADLINES_MS.scan).toBeGreaterThan(32_000);
      // The Android pairing waits up to 30 s for the PC.
      expect(TV_ADD_DEADLINES_MS.pair).toBeGreaterThan(30_000);
    });

    it('gives up on creating the TV, pairing and reading the list when nothing answers', async () => {
      vi.useFakeTimers();
      const outcomes = [
        api.create('pc-casa', 'Sala'),
        api.pair('tv-1', 'ABC123'),
        api.permissionNeeded('tv-1'),
      ].map((call) =>
        call.then(
          () => 'answered',
          () => 'gave up',
        ),
      );
      expect(http.match(() => true)).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(
        Math.max(TV_ADD_DEADLINES_MS.create, TV_ADD_DEADLINES_MS.pair, TV_ADD_DEADLINES_MS.read),
      );
      expect(await Promise.all(outcomes)).toEqual(['gave up', 'gave up', 'gave up']);
    });
  });

  it('returns no PCs when the config has no agent list', async () => {
    const result = api.pcs();
    http.expectOne('/api/v1/tv/config').flush({});
    expect(await result).toEqual([]);
  });

  it('scans with the PC slug and keeps only the TV kinds the remote knows', async () => {
    const result = api.scan('pc-casa');
    const request = http.expectOne((req) => req.url === '/api/v1/tv/tvs/nearby');
    expect(request.request.params.get('agent')).toBe('pc-casa');
    request.flush({
      status: 'ok',
      items: [
        { id: 'n1', kind: 'samsung', name: 'Samsung UN50', controlled: true },
        { id: 'n2', kind: 'android', controlled: 'yes' },
        { id: 'n3', kind: 'roku', name: 'Roku', controlled: true },
        { id: 'n4', kind: 'lg', name: 'LG' },
        { kind: 'android', name: 'sem-id' },
      ],
    });
    expect(await result).toEqual({
      status: 'ok',
      items: [
        { id: 'n1', kind: 'samsung', name: 'Samsung UN50', controlled: true },
        { id: 'n2', kind: 'android', name: null, controlled: false },
        { id: 'n3', kind: 'roku', name: 'Roku', controlled: true },
      ],
    });
  });

  it('reads an unknown scan status as a failure', async () => {
    const result = api.scan('pc-casa');
    http.expectOne((req) => req.url === '/api/v1/tv/tvs/nearby').flush({ status: 'weird' });
    expect(await result).toEqual({ status: 'failed', items: [] });
  });

  it('asks the PC to drive a found TV by its opaque id and reads the answer', async () => {
    const result = api.select('pc-casa', 'a1b2c3d4e5f60718');
    const request = http.expectOne('/api/v1/tv/tvs/nearby/select');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ agentSlug: 'pc-casa', tvId: 'a1b2c3d4e5f60718' });
    request.flush({ status: 'not_found' });
    expect(await result).toBe('not_found');

    const odd = api.select('pc-casa', 'a1b2c3d4e5f60718');
    http.expectOne('/api/v1/tv/tvs/nearby/select').flush({ status: 'weird' });
    expect(await odd).toBe('failed');
  });

  it('creates the TV bound to the PC and keeps only its id', async () => {
    const result = api.create('pc-casa', 'Samsung UN50');
    const request = http.expectOne('/api/v1/tv/tvs?followsJoined=true');
    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual({ agentSlug: 'pc-casa', name: 'Samsung UN50' });
    request.flush({ id: 'nova', permissionNeeded: false });
    expect(await result).toEqual({ id: 'nova' });
  });

  it('rejects a created TV without an id', async () => {
    const result = api.create('pc-casa', 'Samsung UN50');
    http.expectOne('/api/v1/tv/tvs?followsJoined=true').flush({ permissionNeeded: false });
    await expect(result).rejects.toThrow();
  });

  it('reads whether the new TV still needs "Allow" from the admin list', async () => {
    const needed = api.permissionNeeded('nova');
    http.expectOne('/api/v1/tv/tvs?followsJoined=true').flush({
      items: [
        { id: 'casa', permissionNeeded: false },
        { id: 'nova', permissionNeeded: true },
      ],
    });
    expect(await needed).toBe(true);

    const bad = api.permissionNeeded('nova');
    http.expectOne('/api/v1/tv/tvs?followsJoined=true').flush({});
    await expect(bad).rejects.toThrow();
  });

  it('reads a TV missing from the admin list as unknown, not as granted', async () => {
    const gone = api.permissionNeeded('outra');
    http
      .expectOne('/api/v1/tv/tvs?followsJoined=true')
      .flush({ items: [{ id: 'casa', permissionNeeded: false }] });
    expect(await gone).toBeNull();
  });

  it('reads from the TV state whether the pairing is missing', async () => {
    const answers = [
      [{ agentOnline: true, connection: 'not_paired' }, true],
      [{ agentOnline: true, connection: 'hibernating' }, false],
      [{ agentOnline: true, connection: 'disconnected' }, false],
    ] as const;
    for (const [body, expected] of answers) {
      const result = api.notPaired('casa');
      const request = http.expectOne((req) => req.url === '/api/v1/tv/state');
      expect(request.request.params.get('tvId')).toBe('casa');
      request.flush(body);
      expect(await result).toBe(expected);
    }

    const bad = api.notPaired('casa');
    http.expectOne((req) => req.url === '/api/v1/tv/state').flush(null);
    await expect(bad).rejects.toThrow();
  });

  it('asks the TV to show a code with an empty body and sends the code only in the body', async () => {
    const show = api.pair('nova');
    const first = http.expectOne((req) => req.url === '/api/v1/tv/pair');
    expect(first.request.params.get('tvId')).toBe('nova');
    expect(first.request.body).toEqual({});
    first.flush(null);
    await show;

    const finish = api.pair('nova', 'A3F09C');
    const second = http.expectOne((req) => req.url === '/api/v1/tv/pair');
    expect(second.request.params.keys()).toEqual(['tvId']);
    expect(second.request.body).toEqual({ code: 'A3F09C' });
    second.flush(null);
    await finish;
  });

  it('cancels a pending pairing', async () => {
    const result = api.cancelPair('nova');
    const request = http.expectOne((req) => req.url === '/api/v1/tv/pair');
    expect(request.request.params.get('tvId')).toBe('nova');
    expect(request.request.body).toEqual({ cancel: true });
    request.flush(null);
    await result;
  });
});

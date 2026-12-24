import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { TvPromptLease } from './tv-prompt-lease';

const URL = '/api/v1/tv/permission/lease';

describe('TvPromptLease', () => {
  let leases: TvPromptLease;
  let http: HttpTestingController;
  let visibility: DocumentVisibilityState;

  beforeEach(() => {
    vi.useFakeTimers();
    visibility = 'visible';
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    TestBed.configureTestingModule({
      providers: [provideHttpClient(), provideHttpClientTesting()],
    });
    leases = TestBed.inject(TvPromptLease);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => {
    http.verify();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Abre o aval e responde a primeira chamada. */
  async function open(
    answer: Record<string, unknown> | null = { supported: true, seconds: 15 },
    onLost?: () => void,
  ) {
    const held = leases.hold('tv-2', onLost);
    await vi.advanceTimersByTimeAsync(0);
    const first = http.expectOne((r) => r.url === URL);
    expect(first.request.method).toBe('POST');
    expect(first.request.params.get('tvId')).toBe('tv-2');
    expect(first.request.body.active).toBe(true);
    expect(first.request.body.leaseId).toMatch(/^[0-9a-f-]{36}$/);
    first.flush(answer);
    const handle = await held;
    return { handle, id: first.request.body.leaseId as string };
  }

  it('resolves after the first answer and renews every third of the duration', async () => {
    const { handle, id } = await open();
    await vi.advanceTimersByTimeAsync(5000);
    const renewal = http.expectOne((r) => r.url === URL);
    expect(renewal.request.body).toEqual({ leaseId: id, active: true });
    renewal.flush({ supported: true, seconds: 15 });
    await vi.advanceTimersByTimeAsync(5000);
    http.expectOne((r) => r.url === URL).flush({ supported: true, seconds: 15 });
    handle.release();
    http.expectOne((r) => r.url === URL).flush({ supported: true, seconds: 0 });
  });

  it('ends the lease on release and leaves no timer behind', async () => {
    const { handle, id } = await open();
    handle.release();
    const end = http.expectOne((r) => r.url === URL);
    expect(end.request.body).toEqual({ leaseId: id, active: false });
    end.flush({ supported: true, seconds: 0 });
    handle.release(); // segunda vez: nada sai
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    http.expectNone((r) => r.url === URL);
  });

  it('retries a failed renewal at the next turn', async () => {
    const { handle } = await open();
    await vi.advanceTimersByTimeAsync(5000);
    http.expectOne((r) => r.url === URL).flush({}, { status: 500, statusText: 'x' });
    await vi.advanceTimersByTimeAsync(5000);
    http.expectOne((r) => r.url === URL).flush({ supported: true, seconds: 15 });
    expect(handle.lost()).toBe(false);
    handle.release();
    http.expectOne((r) => r.url === URL).flush({ supported: true, seconds: 0 });
  });

  it('ends the lease and reports it lost when the tab goes to the background', async () => {
    const lost = vi.fn();
    const { handle } = await open(undefined, lost);
    visibility = 'hidden';
    document.dispatchEvent(new Event('visibilitychange'));
    const end = http.expectOne((r) => r.url === URL);
    expect(end.request.body.active).toBe(false);
    end.flush({ supported: true, seconds: 0 });
    expect(handle.lost()).toBe(true);
    expect(lost).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    handle.release(); // já terminou: nada mais sai
  });

  it('ends the lease when the page is hidden for good (pagehide)', async () => {
    const lost = vi.fn();
    const { handle } = await open(undefined, lost);
    window.dispatchEvent(new Event('pagehide'));
    http.expectOne((r) => r.url === URL).flush({ supported: true, seconds: 0 });
    expect(handle.lost()).toBe(true);
    expect(lost).toHaveBeenCalledOnce();
  });

  it('does not renew nor end anything with an old agent (supported false)', async () => {
    const { handle } = await open({ supported: false, seconds: 0 });
    await vi.advanceTimersByTimeAsync(60_000);
    http.expectNone((r) => r.url === URL);
    handle.release();
    http.expectNone((r) => r.url === URL);
    expect(handle.lost()).toBe(false);
  });

  it('goes on without renewing when the API is old (404)', async () => {
    const held = leases.hold('tv-2');
    await vi.advanceTimersByTimeAsync(0);
    http.expectOne((r) => r.url === URL).flush({}, { status: 404, statusText: 'Not Found' });
    const handle = await held;
    await vi.advanceTimersByTimeAsync(60_000);
    http.expectNone((r) => r.url === URL);
    expect(handle.lost()).toBe(false);
    handle.release();
  });

  it('is born lost when the screen is already in the background and asks nothing', async () => {
    visibility = 'hidden';
    const lost = vi.fn();
    const handle = await leases.hold('tv-2', lost);
    expect(handle.lost()).toBe(true);
    http.expectNone((r) => r.url === URL);
  });

  it('release before the first answer still ends the lease afterwards', async () => {
    const held = leases.hold('tv-2');
    await vi.advanceTimersByTimeAsync(0);
    const first = http.expectOne((r) => r.url === URL);
    window.dispatchEvent(new Event('pagehide'));
    first.flush({ supported: true, seconds: 15 });
    await held;
    const ends = http.match((r) => r.url === URL);
    expect(ends).toHaveLength(1);
    ends.forEach((r) => r.flush({ supported: true, seconds: 0 }));
  });

  it('answers inside a limit when the server never does, and tells that the lease did not open', async () => {
    const answered = vi.fn();
    const held = leases.hold('tv-2');
    void held.then((handle) => handle.ready?.then(answered));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(answered).toHaveBeenCalledExactlyOnceWith(false);
    (await held).release();
    http.match((r) => r.url === URL);
  });

  it('tries a first call that failed once more: a PC that is coming back gets the lease', async () => {
    const held = leases.hold('tv-2');
    await vi.advanceTimersByTimeAsync(0);
    const first = http.expectOne((r) => r.url === URL);
    first.flush({}, { status: 503, statusText: 'x' });
    const handle = await held;
    await vi.advanceTimersByTimeAsync(1000);
    const second = http.expectOne((r) => r.url === URL);
    expect(second.request.body).toEqual(first.request.body);
    second.flush({ supported: true, seconds: 15 });
    expect(await handle.ready).toBe(true);
    handle.release();
    http.expectOne((r) => r.url === URL).flush({ supported: true, seconds: 0 });
  });
});

import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { DOWN_TIMEOUT_MS, HOLD_HEARTBEAT_MS, UP_RETRY_BACKOFF_MS } from './pc-store';
import { setup, signIn } from './pc-store-test-kit';

describe('PcStore after leaving the screen', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const clickActions = (api: ReturnType<typeof setup>['api']) =>
    (api.click.mock.calls as unknown[][]).map(([, action]) => action);

  /** O DOWN fica no ar até o teste mandar; os UP seguem a regra dada. */
  function hangingDown(api: ReturnType<typeof setup>['api'], up: () => Promise<void>) {
    let finish: () => void = () => undefined;
    api.click.mockImplementation(((_button?: string, action?: string) =>
      action === 'DOWN'
        ? new Promise<void>((resolve) => {
            finish = resolve;
          })
        : up()) as never);
    return () => finish();
  }

  it('leaving while the DOWN is on its way: a failing UP is retried, never re-marked as held, and no heartbeat leaks', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    const finish = hangingDown(api, () => Promise.reject(new HttpErrorResponse({ status: 503 })));
    const starting = store.startDrag();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    finish();
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0));
    await starting;
    expect(clickActions(api)).toEqual(['DOWN', 'UP', 'UP', 'UP']);
    expect(store.dragging()).toBe(false);
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 6);
    expect(api.pointer).not.toHaveBeenCalled();
  });

  it('the retry stops at the first UP that gets through', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    let attempts = 0;
    const finish = hangingDown(api, () =>
      ++attempts === 1 ? Promise.reject(new HttpErrorResponse({ status: 503 })) : Promise.resolve(),
    );
    const starting = store.startDrag();
    await vi.advanceTimersByTimeAsync(0);
    stop();
    finish();
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS[0]);
    await starting;
    expect(clickActions(api)).toEqual(['DOWN', 'UP', 'UP']);
    expect(store.dragging()).toBe(false);
  });

  it('hiding the page while the DOWN is on its way: the UP that fails afterwards leaves no heartbeat either', async () => {
    const { store, api } = setup();
    store.watch();
    const finish = hangingDown(api, () => Promise.reject(new HttpErrorResponse({ status: 503 })));
    const starting = store.startDrag();
    await vi.advanceTimersByTimeAsync(0);
    window.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    finish();
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0));
    await starting;
    expect(store.dragging()).toBe(false);
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 6);
    expect(api.pointer).not.toHaveBeenCalled();
  });

  it('leaving with the button held and the UP failing keeps trying a few times, with no heartbeat', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    await store.toggleDrag();
    api.click.mockClear();
    api.click.mockRejectedValue(new HttpErrorResponse({ status: 503 }));
    stop();
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0));
    expect(clickActions(api)).toEqual(['UP', 'UP', 'UP']);
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 6);
    expect(api.pointer).not.toHaveBeenCalled();
  });

  it('coming back to the screen allows the heartbeat again', async () => {
    const { store, api } = setup();
    const stop = store.watch();
    stop();
    store.watch();
    await store.toggleDrag();
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS);
    expect(api.pointer).toHaveBeenCalledWith(0, 0);
  });
});

describe('PcStore when the account changes while a button is held', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    localStorage.clear();
  });

  const actions = (api: ReturnType<typeof setup>['api']) =>
    (api.click.mock.calls as unknown[][]).map(([, action]) => action);

  it('forgets the held button locally and sends nothing at all (the agent releases it by itself)', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    await store.toggleDrag();
    expect(store.dragging()).toBe(true);
    api.click.mockClear();

    signIn('conta-b');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(HOLD_HEARTBEAT_MS * 6);

    expect(store.dragging()).toBe(false);
    expect(api.click).not.toHaveBeenCalled();
    expect(api.pointer).not.toHaveBeenCalled();
  });

  it('a release retrying a failing UP gives up when the account changes during the wait', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    await store.toggleDrag();
    api.click.mockClear();
    api.click.mockRejectedValue(new HttpErrorResponse({ status: 503 }));

    const releasing = store.release({ persistent: true });
    await vi.advanceTimersByTimeAsync(0);
    expect(actions(api)).toEqual(['UP']);
    signIn('conta-b');
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0));
    await releasing;
    expect(actions(api)).toEqual(['UP']);
  });

  it('the UP that follows a DOWN gives up when the account changed meanwhile', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    let finish: () => void = () => undefined;
    api.click.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const starting = store.startDrag();
    await vi.advanceTimersByTimeAsync(0);
    await store.release();
    signIn('conta-b');
    TestBed.tick();
    finish();
    await starting;
    await vi.advanceTimersByTimeAsync(UP_RETRY_BACKOFF_MS.reduce((sum, ms) => sum + ms, 0));
    expect(actions(api)).toEqual(['DOWN']);
  });

  it('the extra UP after a late DOWN is not sent once the account is another', async () => {
    const { store, api } = setup();
    signIn('conta-a');
    TestBed.tick();
    let finish: () => void = () => undefined;
    api.click.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const starting = store.toggleDrag();
    await vi.advanceTimersByTimeAsync(DOWN_TIMEOUT_MS);
    await starting;
    expect(actions(api)).toEqual(['DOWN', 'UP']);
    signIn('conta-b');
    TestBed.tick();
    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(actions(api)).toEqual(['DOWN', 'UP']);
  });
});

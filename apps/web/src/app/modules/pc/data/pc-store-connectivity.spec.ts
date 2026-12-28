import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { SlowCommandWatch } from '../../../core/connectivity/slow-command';
import { PcReturn } from '../../../core/direct/pc-return';
import { QUIET_DROP_MS } from '../../../core/status/quiet-drop';
import { ClientTelemetry } from '../../../core/telemetry/client-telemetry';
import { PC_POLL_MS } from './pc-store';
import { setup } from './pc-store-test-kit';

describe('PcStore watch', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] }));
  afterEach(() => vi.useRealTimers());

  it('reads the status now and then every poll interval, until stopped', () => {
    const { store, availability } = setup();
    const stop = store.watch();
    expect(availability.refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(PC_POLL_MS * 2);
    expect(availability.refresh).toHaveBeenCalledTimes(3);
    stop();
    vi.advanceTimersByTime(PC_POLL_MS * 3);
    expect(availability.refresh).toHaveBeenCalledTimes(3);
  });

  it('pauses while the tab is hidden', () => {
    const { store, availability } = setup();
    const stop = store.watch();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    vi.advanceTimersByTime(PC_POLL_MS * 2);
    expect(availability.refresh).toHaveBeenCalledTimes(1);
    stop();
    vi.restoreAllMocks();
  });

  it('reads the status at once when the page comes back from the back-forward cache (iPhone Safari)', () => {
    const { store, availability } = setup();
    const stop = store.watch();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: false }));
    expect(availability.refresh).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(availability.refresh).toHaveBeenCalledTimes(2);
    stop();
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(availability.refresh).toHaveBeenCalledTimes(2);
  });

  it('a return announced by both "visible" and a restored page reads the status once', () => {
    const { store, availability } = setup();
    const stop = store.watch();
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    visibility.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    expect(availability.refresh).toHaveBeenCalledTimes(2);
    stop();
    vi.restoreAllMocks();
  });
});

describe('PcStore commands without an answer', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('a command that gets no answer for 3 s raises the "O PC não está respondendo" flag, and it goes away with the answer', async () => {
    const { store, api } = setup();
    const watch = TestBed.inject(SlowCommandWatch);
    let release!: () => void;
    api.click.mockReturnValueOnce(new Promise<void>((resolve) => (release = resolve)));
    const pending = store.click('LEFT');
    await vi.advanceTimersByTimeAsync(2_900);
    expect(watch.isSlow('pc')).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(watch.isSlow('pc')).toBe(true);
    release();
    await expect(pending).resolves.toBeNull();
    expect(watch.isSlow('pc')).toBe(false);
  });

  it('a command that answers in time never raises it', async () => {
    const { store } = setup();
    const watch = TestBed.inject(SlowCommandWatch);
    await store.click('LEFT');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(watch.isSlow('pc')).toBe(false);
  });

  it('a command that fails clears the flag and still shows the failure', async () => {
    const { store, api } = setup();
    const watch = TestBed.inject(SlowCommandWatch);
    let fail!: (error: unknown) => void;
    api.click.mockReturnValueOnce(new Promise<void>((_, reject) => (fail = reject)));
    const pending = store.click('LEFT');
    await vi.advanceTimersByTimeAsync(3_100);
    expect(watch.isSlow('pc')).toBe(true);
    fail(new HttpErrorResponse({ status: 0 }));
    const failure = await pending;
    expect(failure?.kind).toBe('network');
    expect(watch.isSlow('pc')).toBe(false);
    expect(store.notice()?.kind).toBe('network');
  });

  it('a failed command is registered for the owner: module, kind and path, never the message', async () => {
    const { store, api } = setup();
    const record = vi.spyOn(TestBed.inject(ClientTelemetry), 'record');
    api.click.mockRejectedValueOnce(new HttpErrorResponse({ status: 504 }));
    await store.click('LEFT');
    expect(record).toHaveBeenCalledWith({
      kind: 'command-failure',
      module: 'pc',
      code: 'timeout',
      transport: 'cloud',
    });
  });
});

describe('PcStore while the server is replaced', () => {
  beforeEach(() =>
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'],
    }),
  );
  afterEach(() => vi.useRealTimers());

  it('without an answer the state is read again with growing pauses, and only at each poll once it came', async () => {
    const { store, availability } = setup();
    availability.refresh.mockResolvedValue(false);
    const stop = store.watch();
    await vi.advanceTimersByTimeAsync(0);
    for (const [index, pause] of [1_000, 2_000, 4_000].entries()) {
      expect(availability.refresh).toHaveBeenCalledTimes(index + 1);
      await vi.advanceTimersByTimeAsync(pause);
    }
    availability.refresh.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(8_000);
    const settled = availability.refresh.mock.calls.length;
    await vi.advanceTimersByTimeAsync(PC_POLL_MS);
    expect(availability.refresh).toHaveBeenCalledTimes(settled + 1);
    stop();
  });

  it('an answer that waits for the PC to come back is asked again soon, and leaving stops it', async () => {
    const { store, availability } = setup();
    vi.spyOn(TestBed.inject(PcReturn), 'waiting', 'get').mockReturnValue(true);
    const stop = store.watch();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(availability.refresh).toHaveBeenCalledTimes(2);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(availability.refresh).toHaveBeenCalledTimes(2);
  });

  it('a moving finger says nothing in the quiet time of a drop, and does after it', async () => {
    const { store, api } = setup();
    api.pointer.mockRejectedValue(new HttpErrorResponse({ status: 0 }));
    const move = async () => {
      store.movePointer(4, 0, 16);
      await vi.advanceTimersByTimeAsync(1_000);
    };
    for (let passed = 0; passed < QUIET_DROP_MS - 1_000; passed += 1_000) {
      await move();
      expect(store.notice()).toBeNull();
    }
    for (let extra = 0; extra < 3; extra++) await move();
    expect(store.notice()?.kind).toBe('network');
    api.pointer.mockResolvedValue(undefined);
    await move();
    expect(store.notice()).toBeNull();
  });

  it('a click that was lost is told at once: the person has to know it did not happen', async () => {
    const { store, api } = setup();
    api.click.mockRejectedValue(new HttpErrorResponse({ status: 0 }));
    expect((await store.click('LEFT'))?.kind).toBe('network');
    expect(store.notice()?.kind).toBe('network');
  });
});

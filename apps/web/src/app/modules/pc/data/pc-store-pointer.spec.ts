import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { PcChoice } from '../../../core/direct/pc-choice';
import { PcDirect } from './pc-direct';
import { PcApi } from './pc-api';
import { PcPrefs } from './pc-prefs';
import { type PcFailure, pcFailureOf } from './pc-failure';
import { MOVE_SETTLE_MS, PcStorePointer, type PcStorePointerHost } from './pc-store-pointer';
import { QUIET_DROP_MS } from '../../../core/status/quiet-drop';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const flush = () => vi.advanceTimersByTimeAsync(0);

const netError = new HttpErrorResponse({ status: 0 });
const networkFailure: PcFailure = pcFailureOf(netError);
const sessionError = new HttpErrorResponse({ status: 401 });
const sessionFailure: PcFailure = pcFailureOf(sessionError);
const reconnectingError = new HttpErrorResponse({
  status: 503,
  error: { type: 'https://uniover/problems/agent-reconnecting' },
});
const reconnectingFailure: PcFailure = pcFailureOf(reconnectingError);

describe('PcStorePointer', () => {
  let canSend = true;
  let directEnabled = false;
  let account = 'pc-a';
  let scope = 'pc-a';
  let supportsZoom = true;
  let inputGate: Promise<PcFailure | null>;
  let resolveInputGate: (value: PcFailure | null) => void;

  const syncAccount = vi.fn();
  const moved = vi.fn();
  const failed = vi.fn();

  let api: {
    pointer: ReturnType<typeof vi.fn>;
    zoom: ReturnType<typeof vi.fn>;
  };
  let direct: { canUse: () => boolean };
  let choice: { scope: () => string; id: () => string };
  let prefs: {
    sensitivity: () => number;
    pointerAcceleration: () => boolean;
    invertScroll: () => boolean;
    scrollSensitivity: () => number;
  };

  let pointer: PcStorePointer;

  function buildHost(): PcStorePointerHost {
    return {
      canSend: () => canSend,
      supportsZoom: () => supportsZoom,
      account: () => account,
      syncAccount,
      queueInput: (call) => {
        void call();
        return inputGate;
      },
      moved,
      failed,
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    canSend = true;
    directEnabled = false;
    account = 'pc-a';
    supportsZoom = true;
    inputGate = new Promise<PcFailure | null>((resolve) => {
      resolveInputGate = resolve;
    });
    resolveInputGate(null);

    const pointerMock = vi.fn<
      (dx: number, dy: number, scrollX: number, scrollY: number, seq: number) => Promise<void>
    >(async () => undefined);
    const zoomMock = vi.fn<(steps: number) => Promise<void>>(async () => undefined);
    api = { pointer: pointerMock, zoom: zoomMock };
    direct = { canUse: () => directEnabled };
    choice = { scope: () => scope, id: () => account };
    prefs = {
      sensitivity: () => 4,
      pointerAcceleration: () => false,
      invertScroll: () => false,
      scrollSensitivity: () => 4,
    };

    TestBed.configureTestingModule({
      providers: [
        { provide: PcApi, useValue: api },
        { provide: PcDirect, useValue: direct },
        { provide: PcChoice, useValue: choice },
        { provide: PcPrefs, useValue: prefs },
      ],
    });

    pointer = TestBed.runInInjectionContext(() => new PcStorePointer(buildHost()));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('pointer moves', () => {
    it('starts not busy', () => {
      expect(pointer.busy).toBe(false);
    });

    it('sends the pointer move to the API', async () => {
      pointer.move(30, 0, 100);
      expect(api.pointer).toHaveBeenCalledWith(30, 0, 0, 0, 1);
      expect(syncAccount).toHaveBeenCalledTimes(1);
      await flush();
      expect(moved).toHaveBeenCalledTimes(1);
    });

    it('sends nothing when the PC cannot receive, but still syncs the account', async () => {
      canSend = false;
      pointer.move(30, 0, 100);
      await flush();
      expect(api.pointer).not.toHaveBeenCalled();
      expect(moved).not.toHaveBeenCalled();
      expect(failed).not.toHaveBeenCalled();
      expect(syncAccount).toHaveBeenCalledTimes(1);
    });

    it('keeps the pixel fraction until a whole step is complete', async () => {
      pointer.move(0.5, 0, 100);
      expect(api.pointer).not.toHaveBeenCalled();
      pointer.move(0.5, 0, 100);
      expect(api.pointer).toHaveBeenCalledTimes(1);
      expect(api.pointer).toHaveBeenCalledWith(1, 0, 0, 0, 1);
    });

    it('applies the acceleration of the chosen sensitivity', async () => {
      prefs.sensitivity = () => 5;
      prefs.pointerAcceleration = () => true;
      pointer.move(10, 0, 100);
      expect(api.pointer).toHaveBeenCalledWith(14, 0, 0, 0, 1);
    });

    it('stays busy while the move response does not arrive', async () => {
      const gate = deferred<void>();
      api.pointer.mockImplementation(() => gate.promise);
      pointer.move(10, 0, 100);
      expect(pointer.busy).toBe(true);
      gate.resolve();
      await flush();
      expect(pointer.busy).toBe(false);
    });

    it('waits for the move to arrive before releasing the button (drag)', async () => {
      pointer.hold();
      pointer.move(10, 0, 100);
      expect(api.pointer).not.toHaveBeenCalled();
      pointer.resume();
      expect(api.pointer).toHaveBeenCalledTimes(1);
      expect(api.pointer).toHaveBeenCalledWith(10, 0, 0, 0, 1);
      await flush();
      expect(moved).toHaveBeenCalledTimes(1);
    });

    it('a hold overrides another: only the last resume releases', async () => {
      pointer.hold();
      pointer.hold();
      pointer.move(5, 0, 100);
      expect(api.pointer).not.toHaveBeenCalled();
      pointer.resume();
      expect(api.pointer).not.toHaveBeenCalled();
      pointer.resume();
      expect(api.pointer).toHaveBeenCalledTimes(1);
      expect(api.pointer).toHaveBeenCalledWith(5, 0, 0, 0, 1);
    });

    it('the finger leaving flushes what was held', async () => {
      pointer.hold();
      pointer.move(7, 0, 100);
      await pointer.endGesture();
      expect(api.pointer).toHaveBeenCalledTimes(1);
      expect(api.pointer).toHaveBeenCalledWith(7, 0, 0, 0, 1);
    });

    it('on the direct channel settle does not wait and returns true', async () => {
      directEnabled = true;
      api.pointer.mockImplementation(() => deferred<void>().promise);
      pointer.move(10, 0, 100);
      await expect(pointer.settle()).resolves.toBe(true);
      expect(api.pointer).toHaveBeenCalledWith(10, 0, 0, 0, 1);
    });

    it('settle waits for in-flight moves and gives up after the limit', async () => {
      const gate = deferred<void>();
      api.pointer.mockImplementation(() => gate.promise);
      pointer.move(10, 0, 100);
      const settled = pointer.settle();
      await vi.advanceTimersByTimeAsync(MOVE_SETTLE_MS);
      await expect(settled).resolves.toBe(false);
    });

    it('settle completes when an in-flight move answers in time', async () => {
      const gate = deferred<void>();
      api.pointer.mockImplementation(() => gate.promise);
      pointer.move(10, 0, 100);
      const settled = pointer.settle();
      gate.resolve();
      await expect(settled).resolves.toBe(true);
    });

    it('a move from another account never leaves, not even after being sent', async () => {
      pointer.move(10, 0, 100);
      expect(api.pointer).toHaveBeenCalledTimes(1);
      pointer.move(10, 0, 100);
      expect(api.pointer).toHaveBeenCalledTimes(1); // the second one waits on the rate timer
      scope = 'pc-b';
      await vi.advanceTimersByTimeAsync(32); // rate interval elapses; the queued move is dropped by the scope check
      expect(api.pointer).toHaveBeenCalledTimes(1);
      expect(syncAccount).toHaveBeenCalled();
      scope = 'pc-a';
      pointer.move(3, 0, 100);
      expect(api.pointer).toHaveBeenCalledTimes(1); // still on the rate timer
      await vi.advanceTimersByTimeAsync(100);
      expect(api.pointer).toHaveBeenCalledWith(3, 0, 0, 0, 3); // the dropped dispatch already used seq 2
      await flush();
      expect(moved).toHaveBeenCalledTimes(1);
    });
  });

  describe('two-finger scroll', () => {
    it('sends the scroll with the chosen direction and sensitivity', async () => {
      pointer.scroll(0, 40, 100);
      await flush();
      expect(api.pointer).toHaveBeenCalledWith(0, 0, 0, -163, 1);
    });

    it('inverts the direction when the option is on', async () => {
      prefs.invertScroll = () => true;
      pointer.scroll(0, 40, 100);
      await flush();
      expect(api.pointer).toHaveBeenCalledWith(0, 0, 0, 163, 1);
    });

    it('scrolls farther with higher scroll sensitivity', async () => {
      prefs.scrollSensitivity = () => 6;
      pointer.scroll(0, 40, 100);
      await flush();
      expect(api.pointer).toHaveBeenCalledWith(0, 0, 0, -261, 1);
    });

    it('keeps the wheel fraction between slides', async () => {
      pointer.scroll(0, 10, 100);
      expect(api.pointer).toHaveBeenCalledWith(0, 0, 0, -32, 1);
      pointer.scroll(0, 10, 100);
      await vi.advanceTimersByTimeAsync(100);
      expect(api.pointer.mock.calls).toEqual([
        [0, 0, 0, -32, 1],
        [0, 0, 0, -33, 2],
      ]);
    });

    it('sends nothing without a slide', async () => {
      pointer.scroll(0, 0, 100);
      await flush();
      expect(api.pointer).not.toHaveBeenCalled();
    });

    it('sends nothing when the PC cannot receive', async () => {
      canSend = false;
      pointer.scroll(0, 40, 100);
      await flush();
      expect(api.pointer).not.toHaveBeenCalled();
      expect(syncAccount).toHaveBeenCalledTimes(1);
    });
  });

  describe('pinch zoom', () => {
    it('clips the steps and sends them one at a time', async () => {
      pointer.zoom(40);
      await flush();
      expect(api.zoom).toHaveBeenCalledTimes(3);
      expect(api.zoom.mock.calls).toEqual([[12], [12], [12]]);
    });

    it('sends what is left on the last step', async () => {
      pointer.zoom(13);
      await flush();
      expect(api.zoom.mock.calls).toEqual([[12], [1]]);
    });

    it('goes down with negative steps', async () => {
      pointer.zoom(-25);
      await flush();
      expect(api.zoom.mock.calls).toEqual([[-12], [-12], [-1]]);
    });

    it('ignores zero, non-numbers and values below one step', async () => {
      pointer.zoom(0);
      pointer.zoom(0.9);
      pointer.zoom(NaN);
      pointer.zoom(Infinity);
      await flush();
      expect(api.zoom).not.toHaveBeenCalled();
    });

    it('does not zoom without PC support or without the ability to send', async () => {
      supportsZoom = false;
      pointer.zoom(10);
      canSend = false;
      supportsZoom = true;
      pointer.zoom(10);
      await flush();
      expect(api.zoom).not.toHaveBeenCalled();
      expect(syncAccount).toHaveBeenCalledTimes(2);
    });

    it('stops at the first step when the input queue fails', async () => {
      const gate = deferred<PcFailure | null>();
      inputGate = gate.promise;
      resolveInputGate = gate.resolve;
      pointer.zoom(40);
      await flush();
      expect(api.zoom).toHaveBeenCalledTimes(1);
      expect(api.zoom).toHaveBeenCalledWith(12);
      gate.resolve(networkFailure);
      await flush();
      expect(api.zoom).toHaveBeenCalledTimes(1); // stops at the first step
      gate.resolve(null);
      await flush();
      pointer.zoom(5);
      await flush();
      expect(api.zoom.mock.calls).toEqual([[12], [5]]);
    });
  });

  describe('quiet drops', () => {
    it('a quick network drop is quiet', async () => {
      api.pointer.mockRejectedValue(netError);
      pointer.move(10, 0, 100);
      await flush();
      expect(failed).toHaveBeenCalledWith(networkFailure, true);
      expect(moved).not.toHaveBeenCalled();
    });

    it('two consecutive network drops are still quiet', async () => {
      api.pointer.mockRejectedValue(netError);
      pointer.move(10, 0, 100);
      pointer.move(10, 0, 100);
      await pointer.settle();
      expect(failed).toHaveBeenCalledTimes(2);
      expect(failed).toHaveBeenCalledWith(networkFailure, true);
    });

    it('an isolated drop after long silence is quiet again', async () => {
      api.pointer.mockRejectedValue(netError);
      pointer.move(10, 0, 100);
      await pointer.settle();
      vi.setSystemTime(new Date(Date.now() + 2 * QUIET_DROP_MS));
      pointer.move(10, 0, 100);
      await pointer.settle();
      expect(failed).toHaveBeenLastCalledWith(networkFailure, true);
    });

    it('after the window, the same drop is not quiet', async () => {
      api.pointer.mockRejectedValue(netError);
      pointer.move(10, 0, 100);
      await pointer.settle();
      expect(failed).toHaveBeenLastCalledWith(networkFailure, true);
      vi.setSystemTime(new Date(Date.now() + 10_000));
      pointer.move(10, 0, 100);
      await pointer.settle();
      expect(failed).toHaveBeenLastCalledWith(networkFailure, true);
      vi.setSystemTime(new Date(Date.now() + 15_000));
      pointer.move(10, 0, 100);
      await pointer.settle();
      expect(failed).toHaveBeenLastCalledWith(networkFailure, false);
    });

    it('a session drop is never quiet', async () => {
      api.pointer.mockRejectedValue(sessionError);
      pointer.move(10, 0, 100);
      await flush();
      expect(failed).toHaveBeenCalledWith(sessionFailure, false);
    });

    it('reconnecting is also quiet', async () => {
      api.pointer.mockRejectedValue(reconnectingError);
      pointer.move(10, 0, 100);
      await flush();
      expect(failed).toHaveBeenCalledWith(reconnectingFailure, true);
    });

    it('discards the quiet-drop history when changing PC', async () => {
      api.pointer.mockRejectedValue(netError);
      pointer.move(10, 0, 100);
      await pointer.settle();
      expect(failed).toHaveBeenCalledWith(networkFailure, true);
      pointer.discard();
      vi.setSystemTime(new Date(Date.now() + QUIET_DROP_MS + 5_000));
      pointer.move(10, 0, 100);
      await pointer.settle();
      expect(failed).toHaveBeenLastCalledWith(networkFailure, true);
    });
  });

  describe('beginGesture and discard', () => {
    it('beginGesture resets the accelerator and scroller fractions', async () => {
      pointer.move(0.6, 0, 100);
      pointer.beginGesture();
      expect(api.pointer).not.toHaveBeenCalled();
      pointer.move(0.6, 0, 100);
      expect(api.pointer).not.toHaveBeenCalled();
      pointer.move(0.6, 0, 100);
      expect(api.pointer).toHaveBeenCalledTimes(1);
      expect(api.pointer).toHaveBeenCalledWith(1, 0, 0, 0, 1);
    });

    it('discards the move still waiting', async () => {
      pointer.move(10, 0, 100);
      expect(api.pointer).toHaveBeenCalledTimes(1);
      pointer.move(10, 0, 100);
      expect(api.pointer).toHaveBeenCalledTimes(1); // the second one waits on the rate timer
      pointer.discard();
      await vi.advanceTimersByTimeAsync(100);
      expect(api.pointer).toHaveBeenCalledTimes(1);
    });
  });
});

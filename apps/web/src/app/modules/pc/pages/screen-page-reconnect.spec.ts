import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ScreenConnectionState, type ScreenLink } from '../data/screen-connection-state';
import type { ScreenFailureCause } from '../data/screen-failure';
import { ScreenPageReconnect } from './screen-page-reconnect';

const SESSION = {} as ScreenLink;

/** A warm page on show with the last frame of monitor 7, the channel up and every source writable. */
function setup() {
  const state = new ScreenConnectionState();
  state.hasFrame.set(true);
  state.monitorId.set(7);
  const sources = {
    state,
    canOpen: signal(true),
    visible: signal(true),
    leaving: signal(false),
    probing: signal(false),
    warm: signal(true),
    delaysMs: signal<readonly number[]>([100, 200]),
    limitMs: signal(10_000),
    quietRetryMs: signal(1_000),
    reopen: vi.fn<(monitorId: number | null) => void>(),
    openBehind: vi.fn<(monitorId: number | null) => void>(),
    giveUp: vi.fn<(cause: ScreenFailureCause) => void>(),
  };
  const reconnect = TestBed.runInInjectionContext(() => {
    const created = new ScreenPageReconnect(sources);
    created.watch();
    return created;
  });
  TestBed.tick();
  const wait = (ms: number) => {
    vi.advanceTimersByTime(ms);
    TestBed.tick();
  };
  return { ...sources, reconnect, wait };
}

describe('ScreenPageReconnect', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  describe('after a drop', () => {
    it('opens the same monitor again when the wait is over', () => {
      const { state, reconnect, reopen, wait } = setup();
      expect(reconnect.schedule('channel-closed')).toBe(true);
      expect(state.reconnecting()).toBe(true);
      wait(99);
      expect(reopen).not.toHaveBeenCalled();
      wait(1);
      expect(reopen).toHaveBeenCalledExactlyOnceWith(7);
    });

    it('waits longer each time, repeats the last wait and never stops', () => {
      const { limitMs, reconnect, reopen, wait } = setup();
      limitMs.set(60_000);
      for (const [index, delay] of [100, 200, ...Array<number>(20).fill(200)].entries()) {
        expect(reconnect.schedule('frame-timeout')).toBe(true);
        wait(delay - 1);
        expect(reopen).toHaveBeenCalledTimes(index);
        wait(1);
        expect(reopen).toHaveBeenCalledTimes(index + 1);
      }
    });

    it('does not retry a cold page, one going away or a refusal', () => {
      const { state, warm, leaving, reconnect } = setup();
      warm.set(false);
      expect(reconnect.schedule('channel-closed')).toBe(false);
      warm.set(true);
      leaving.set(true);
      expect(reconnect.schedule('channel-closed')).toBe(false);
      leaving.set(false);
      expect(reconnect.schedule('forbidden')).toBe(false);
      expect(state.reconnecting()).toBe(false);
      expect(reconnect.underway).toBe(false);
    });

    it('retries a first open that never had a frame', () => {
      const { state, reconnect, reopen, wait } = setup();
      state.hasFrame.set(false);
      expect(reconnect.schedule('offer-unavailable')).toBe(true);
      wait(100);
      expect(reopen).toHaveBeenCalledOnce();
    });

    it.each(['the channel', 'the page'] as const)('tries at once when %s is back', (what) => {
      const { canOpen, visible, delaysMs, reconnect, reopen } = setup();
      delaysMs.set([15_000]);
      reconnect.schedule('channel-closed');
      const back = what === 'the page' ? visible : canOpen;
      back.set(false);
      TestBed.tick();
      back.set(true);
      TestBed.tick();
      expect(reopen).toHaveBeenCalledOnce();
    });

    it('holds an attempt that is due until the page can open the screen', () => {
      const { canOpen, visible, leaving, probing, reconnect, reopen, wait } = setup();
      canOpen.set(false);
      visible.set(false);
      probing.set(true);
      reconnect.schedule('channel-closed');
      leaving.set(true);
      wait(100);
      for (const free of [
        () => canOpen.set(true),
        () => visible.set(true),
        () => probing.set(false),
      ]) {
        free();
        TestBed.tick();
        expect(reopen).not.toHaveBeenCalled();
      }
      leaving.set(false);
      TestBed.tick();
      expect(reopen).toHaveBeenCalledOnce();
    });

    it('opens nothing when a session is already there', () => {
      const { state, reconnect, reopen, wait } = setup();
      reconnect.schedule('channel-closed');
      state.link = SESSION;
      wait(100);
      expect(reopen).not.toHaveBeenCalled();
    });

    it('gives up at the time limit, counted from the first drop, with the last cause', () => {
      const { limitMs, reconnect, giveUp, wait } = setup();
      limitMs.set(500);
      reconnect.schedule('channel-closed');
      wait(300);
      reconnect.schedule('frame-timeout');
      wait(199);
      expect(giveUp).not.toHaveBeenCalled();
      wait(1);
      expect(giveUp).toHaveBeenCalledExactlyOnceWith('frame-timeout');
    });

    it('does not cut an attempt that is open at the time limit: it ends the image only if that one fails', () => {
      const { state, limitMs, reconnect, giveUp, wait } = setup();
      limitMs.set(500);
      reconnect.schedule('channel-closed');
      state.link = SESSION;
      wait(500);
      expect(giveUp).not.toHaveBeenCalled();
      expect(reconnect.schedule('start-timeout')).toBe(false);
      reconnect.cancel();
      expect(reconnect.schedule('channel-closed')).toBe(true);
    });

    it('drops the pending attempt, the limit and the count when cancelled', () => {
      const { state, reconnect, reopen, giveUp, wait } = setup();
      reconnect.schedule('channel-closed');
      wait(100);
      reconnect.schedule('channel-closed');
      expect(reconnect.underway).toBe(true);
      reconnect.cancel();
      expect(state.reconnecting()).toBe(false);
      expect(reconnect.underway).toBe(false);
      wait(20_000);
      expect(reopen).toHaveBeenCalledOnce();
      expect(giveUp).not.toHaveBeenCalled();

      reconnect.schedule('channel-closed');
      wait(100);
      expect(reopen).toHaveBeenCalledTimes(2);
    });
  });

  describe('after it gave up', () => {
    it('opens behind what is on show after the quiet wait', () => {
      const { reconnect, openBehind, reopen, wait } = setup();
      reconnect.planQuiet();
      expect(reconnect.stillTrying()).toBe(true);
      wait(999);
      expect(openBehind).not.toHaveBeenCalled();
      wait(1);
      expect(openBehind).toHaveBeenCalledExactlyOnceWith(7);
      expect(reopen).not.toHaveBeenCalled();
    });

    it('opens at once when the channel comes back', () => {
      const { canOpen, reconnect, openBehind } = setup();
      reconnect.planQuiet();
      canOpen.set(false);
      TestBed.tick();
      expect(openBehind).not.toHaveBeenCalled();
      canOpen.set(true);
      TestBed.tick();
      expect(openBehind).toHaveBeenCalledOnce();
    });

    it('opens at once when the channel changed', () => {
      const { reconnect, openBehind } = setup();
      reconnect.planQuiet();
      reconnect.hurryQuiet();
      TestBed.tick();
      expect(openBehind).toHaveBeenCalledOnce();
    });

    it('opens nothing while another session is opening behind', () => {
      const { state, reconnect, openBehind, wait } = setup();
      state.standby = SESSION;
      reconnect.planQuiet();
      wait(1_000);
      expect(openBehind).not.toHaveBeenCalled();
    });

    it.each<[ScreenFailureCause, boolean]>([
      ['device-pending', true],
      ['device-unknown', true],
      ['access-lost', true],
      ['device-denied', false],
      ['forbidden', false],
      ['offer-forbidden', false],
    ])('a page that ended with %s goes on asking: %s', (cause, asks) => {
      const { state, openBehind, wait } = setup();
      state.failure.set(cause);
      state.phase.set('failed');
      TestBed.tick();
      wait(1_000);
      expect(openBehind).toHaveBeenCalledTimes(asks ? 1 : 0);
    });

    it('stops the quiet attempts', () => {
      const { reconnect, openBehind, wait } = setup();
      reconnect.planQuiet();
      reconnect.stopQuiet();
      expect(reconnect.stillTrying()).toBe(false);
      wait(5_000);
      expect(openBehind).not.toHaveBeenCalled();
    });
  });
});

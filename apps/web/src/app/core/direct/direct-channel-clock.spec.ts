import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CHECK_MS,
  CLOCK_RETRY_MS,
  CLOCK_TIMEOUT_MS,
  DirectClock,
  PING_MS,
  STALL_CONFIRMATIONS,
  STALL_MS,
} from './direct-channel-clock';
import type { Link } from './direct-link';

function setup(readyState: RTCDataChannelState = 'open') {
  const send = vi.fn<(data: string) => void>();
  // A link that never drops unless the test says so.
  let drop: (reason: Error) => void = () => undefined;
  const dropped = new Promise<never>((_, reject) => (drop = reject));
  dropped.catch(() => undefined);
  const link = { pointer: { readyState, send }, dropped } as unknown as Link;
  const pings = () =>
    send.mock.calls.map(([data]) => JSON.parse(data) as { k: string; n: number; r: number | null });
  return { clock: new DirectClock(), link, send, pings, drop };
}

/** Follows a promise without awaiting it, to see whether it has settled. */
function follow(promise: Promise<void>) {
  const state = { outcome: 'pending' as 'pending' | 'resolved' | 'rejected', error: '' };
  promise.then(
    () => (state.outcome = 'resolved'),
    (error: Error) => {
      state.outcome = 'rejected';
      state.error = error.message;
    },
  );
  return state;
}

describe('DirectClock', () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date', 'performance'],
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('opening clock sync', () => {
    it('sends one ping on begin and the second on sync, which resolves on synced', async () => {
      const { clock, link, pings } = setup();

      clock.begin(link);
      expect(pings().map((ping) => ping.n)).toEqual([1]);
      clock.answered(1);

      const sync = follow(clock.sync(link));
      expect(pings().map((ping) => ping.n)).toEqual([1, 2]);
      await vi.advanceTimersByTimeAsync(0);
      expect(sync.outcome).toBe('pending');

      clock.answered(2);
      clock.synced();
      await vi.advanceTimersByTimeAsync(0);
      expect(sync.outcome).toBe('resolved');

      await vi.advanceTimersByTimeAsync(CLOCK_TIMEOUT_MS);
      expect(pings()).toHaveLength(2);
    });

    it('returns at once when the scale arrived before sync', async () => {
      const { clock, link, pings } = setup();

      clock.begin(link);
      clock.synced();
      await clock.sync(link);

      expect(pings()).toHaveLength(1);
    });

    it('pings again after CLOCK_RETRY_MS while the answer is missing', async () => {
      const { clock, link, pings } = setup();
      clock.begin(link);
      const sync = follow(clock.sync(link));

      await vi.advanceTimersByTimeAsync(CLOCK_RETRY_MS - 1);
      expect(pings()).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(pings().map((ping) => ping.n)).toEqual([1, 2, 3]);

      clock.synced();
      await vi.advanceTimersByTimeAsync(0);
      expect(sync.outcome).toBe('resolved');
    });

    it('pings once more right away when the latest ping is answered without a scale', async () => {
      const { clock, link, pings } = setup();
      clock.begin(link);
      clock.unsynced(link, 1);
      expect(pings()).toHaveLength(1);

      const sync = follow(clock.sync(link));
      clock.unsynced(link, 1);
      expect(pings()).toHaveLength(2);
      clock.unsynced(link, 2);
      expect(pings()).toHaveLength(3);
      clock.unsynced(link, 3);
      expect(pings()).toHaveLength(3);

      clock.synced();
      await vi.advanceTimersByTimeAsync(0);
      expect(sync.outcome).toBe('resolved');
    });

    it('rejects after CLOCK_TIMEOUT_MS and stops retrying', async () => {
      const { clock, link, pings } = setup();
      clock.begin(link);
      const sync = follow(clock.sync(link));

      await vi.advanceTimersByTimeAsync(CLOCK_TIMEOUT_MS - 1);
      expect(sync.outcome).toBe('pending');
      await vi.advanceTimersByTimeAsync(1);
      expect(sync).toEqual({ outcome: 'rejected', error: 'sem relógio' });

      const sent = pings().length;
      await vi.advanceTimersByTimeAsync(CLOCK_TIMEOUT_MS);
      expect(pings()).toHaveLength(sent);
    });

    it('rejects and stops retrying when the link drops', async () => {
      const { clock, link, pings, drop } = setup();
      clock.begin(link);
      const sync = follow(clock.sync(link));

      drop(new Error('link gone'));
      await vi.advanceTimersByTimeAsync(0);
      expect(sync).toEqual({ outcome: 'rejected', error: 'link gone' });

      await vi.advanceTimersByTimeAsync(CLOCK_RETRY_MS * 3);
      expect(pings()).toHaveLength(2);
    });
  });

  describe('round trip time', () => {
    it('measures from the matching ping and reports it in the next one', () => {
      const { clock, link, pings } = setup();
      clock.send(link);
      vi.advanceTimersByTime(30);
      clock.send(link);
      vi.advanceTimersByTime(12);

      expect(clock.answered(1)).toBe(42);
      expect(clock.answered(2)).toBe(12);
      clock.send(link);

      expect(pings().map((ping) => ping.r)).toEqual([null, null, 12]);
    });

    it('ignores unknown and repeated answers', () => {
      const { clock, link, pings } = setup();
      clock.send(link);
      vi.advanceTimersByTime(20);

      expect(clock.answered(99)).toBeNull();
      expect(clock.answered(1)).toBe(20);
      vi.advanceTimersByTime(20);
      expect(clock.answered(1)).toBeNull();
      clock.send(link);

      expect(pings().at(-1)?.r).toBe(20);
    });

    it('remembers only the eight latest pings', () => {
      const { clock, link } = setup();
      for (let i = 0; i < 9; i++) clock.send(link);

      expect(clock.answered(1)).toBeNull();
      expect(clock.answered(2)).toBe(0);
    });

    it('does not write to a channel that is not open', () => {
      const { clock, link, send } = setup('closing');

      clock.send(link);

      expect(send).not.toHaveBeenCalled();
    });

    it('swallows a send failure', () => {
      const { clock, link, send } = setup();
      send.mockImplementation(() => {
        throw new Error('closed');
      });

      expect(() => clock.send(link)).not.toThrow();
    });
  });

  describe('stall detection', () => {
    /** Each beat checks the silence, as the channel does. */
    function beating() {
      const clock = new DirectClock();
      const verdicts: boolean[] = [];
      clock.start(() => verdicts.push(clock.stalled()));
      return { clock, verdicts };
    }

    /** Beats that still find the silence within STALL_MS. */
    const quietBeats = Math.floor(STALL_MS / PING_MS);

    it('declares the stall only on the second consecutive late check', () => {
      const { verdicts } = beating();

      vi.advanceTimersByTime(PING_MS * (quietBeats + 1));
      expect(verdicts).toEqual(Array(quietBeats + 1).fill(false));

      vi.advanceTimersByTime(PING_MS * (STALL_CONFIRMATIONS - 1));
      expect(verdicts.at(-1)).toBe(true);
      expect(verdicts.filter(Boolean)).toHaveLength(1);
    });

    it('does not count a silence of exactly STALL_MS', () => {
      const clock = new DirectClock();
      clock.start(() => undefined);

      vi.advanceTimersByTime(STALL_MS);

      expect(clock.stalled()).toBe(false);
      expect(clock.stalled()).toBe(false);
    });

    it('starts the count over when a pong arrives', () => {
      const { clock, verdicts } = beating();
      vi.advanceTimersByTime(PING_MS * (quietBeats + 1));

      clock.answered(99);
      vi.advanceTimersByTime(PING_MS * (quietBeats + 1));
      expect(verdicts).not.toContain(true);

      vi.advanceTimersByTime(PING_MS);
      expect(verdicts.at(-1)).toBe(true);
    });

    it('starts the count over on a new start', () => {
      const clock = new DirectClock();
      clock.start(() => undefined);
      vi.advanceTimersByTime(STALL_MS + 1);
      expect(clock.stalled()).toBe(false);
      clock.stop();

      clock.start(() => undefined);
      vi.advanceTimersByTime(STALL_MS + 1);

      expect(clock.stalled()).toBe(false);
      expect(clock.stalled()).toBe(true);
    });
  });

  describe('check', () => {
    function checking() {
      const { clock, link, pings } = setup();
      const silent = vi.fn();
      clock.check(link, silent);
      return { clock, link, pings, silent };
    }

    it('pings at once and reports a silence of CHECK_MS, once', () => {
      const { pings, silent } = checking();
      expect(pings()).toHaveLength(1);

      vi.advanceTimersByTime(CHECK_MS - 1);
      expect(silent).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(silent).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it.each([
      ['a pong', (clock: DirectClock) => clock.answered(1)],
      ['anything else on the channel', (clock: DirectClock) => clock.alive()],
      ['the end of the channel', (clock: DirectClock) => clock.stop()],
    ])('is over with %s', (_, end) => {
      const { clock, silent } = checking();
      vi.advanceTimersByTime(CHECK_MS - 1);
      end(clock);
      vi.advanceTimersByTime(CHECK_MS);
      expect(silent).not.toHaveBeenCalled();
    });

    it('is one while it waits, and another one can follow it', () => {
      const { clock, link, pings, silent } = checking();
      vi.advanceTimersByTime(CHECK_MS / 2);
      clock.check(link, silent);
      expect(pings()).toHaveLength(1);
      vi.advanceTimersByTime(CHECK_MS / 2);
      expect(silent).toHaveBeenCalledTimes(1);

      clock.check(link, silent);
      expect(pings()).toHaveLength(2);
    });
  });

  describe('stop', () => {
    it('ends the beat and leaves no timer behind', () => {
      const clock = new DirectClock();
      const beat = vi.fn();
      clock.start(beat);
      vi.advanceTimersByTime(PING_MS);
      expect(beat).toHaveBeenCalledTimes(1);

      clock.stop();
      vi.advanceTimersByTime(PING_MS * 10);

      expect(beat).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('forgets the pings in flight', () => {
      const { clock, link } = setup();
      clock.send(link);

      clock.stop();

      expect(clock.answered(1)).toBeNull();
    });
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import { DirectBackoff } from './direct-backoff';
import {
  AT_ONCE_RETRY_GAP_MS,
  DIRECT_BACKOFF_MS,
  RETURN_RETRY_GAP_MS,
  STABLE_MS,
  STALLED_FIRST_RETRY_MS,
} from './direct-channel-timing';

describe('DirectBackoff', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('uses progressive delays, caps at the last delay, and ignores duplicate schedules', async () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const backoff = new DirectBackoff(retry);

    for (let attempt = 0; attempt < DIRECT_BACKOFF_MS.length + 2; attempt++) {
      const delay = DIRECT_BACKOFF_MS[Math.min(attempt, DIRECT_BACKOFF_MS.length - 1)]!;
      backoff.schedule();
      backoff.schedule();
      expect(backoff.pending).toBe(true);
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(retry).toHaveBeenCalledTimes(attempt);
      await vi.advanceTimersByTimeAsync(1);
      expect(retry).toHaveBeenCalledTimes(attempt + 1);
      expect(backoff.pending).toBe(false);
    }
  });

  it('uses the stalled retry once per stable window without advancing the backoff', async () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const backoff = new DirectBackoff(retry);

    backoff.schedule('stalled');
    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS);
    expect(retry).toHaveBeenCalledTimes(1);

    backoff.schedule('stalled');
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! - 1);
    expect(retry).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(retry).toHaveBeenCalledTimes(2);

    backoff.restart();
    await vi.advanceTimersByTimeAsync(STABLE_MS);
    backoff.schedule('stalled');
    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS);
    expect(retry).toHaveBeenCalledTimes(3);
  });

  it('retries immediately for a retained image, respecting the retry gap', async () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const backoff = new DirectBackoff(retry);

    backoff.schedule(undefined, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(retry).toHaveBeenCalledTimes(1);

    backoff.schedule(undefined, true);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]! - 1);
    expect(retry).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(retry).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(AT_ONCE_RETRY_GAP_MS);
    backoff.schedule(undefined, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(retry).toHaveBeenCalledTimes(3);
  });

  it('clear cancels a pending timer without resetting the backoff step', async () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const backoff = new DirectBackoff(retry);

    backoff.schedule();
    backoff.clear();
    expect(backoff.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    expect(retry).not.toHaveBeenCalled();

    backoff.schedule();
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[1]!);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('restart resets attempts and forget clears cooldown state', async () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const backoff = new DirectBackoff(retry);

    backoff.schedule();
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    backoff.restart();
    backoff.schedule();
    await vi.advanceTimersByTimeAsync(DIRECT_BACKOFF_MS[0]!);
    expect(retry).toHaveBeenCalledTimes(2);

    backoff.schedule(undefined, true);
    await vi.advanceTimersByTimeAsync(0);
    backoff.forget();
    backoff.schedule(undefined, true);
    await vi.advanceTimersByTimeAsync(0);
    expect(retry).toHaveBeenCalledTimes(4);

    backoff.schedule('stalled');
    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS);
    backoff.forget();
    backoff.schedule('stalled');
    await vi.advanceTimersByTimeAsync(STALLED_FIRST_RETRY_MS);
    expect(retry).toHaveBeenCalledTimes(6);
  });

  it('brings the scheduled try forward when the PC is back, and never puts it off', async () => {
    vi.useFakeTimers();
    const retry = vi.fn();
    const backoff = new DirectBackoff(retry);
    backoff.hurry();
    await vi.advanceTimersByTimeAsync(0);
    expect(retry).not.toHaveBeenCalled();

    backoff.schedule();
    backoff.hurry();
    await vi.advanceTimersByTimeAsync(0);
    expect(retry).toHaveBeenCalledTimes(1);

    // The next return comes soon after: its try waits for the gap, not for the whole wait.
    backoff.schedule();
    await vi.advanceTimersByTimeAsync(1_000);
    backoff.hurry();
    backoff.hurry();
    await vi.advanceTimersByTimeAsync(RETURN_RETRY_GAP_MS - 1_001);
    expect(retry).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(retry).toHaveBeenCalledTimes(2);
  });
});

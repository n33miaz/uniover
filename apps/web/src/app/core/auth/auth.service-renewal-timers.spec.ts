import type { SessionState, SessionStatus } from '../session/session-state';
import { QUIET_DROP_MS } from '../status/quiet-drop';
import type { AuthConfig } from './auth-config';
import { RenewalTimers } from './auth.service-renewal-timers';

describe('RenewalTimers', () => {
  function setup(initial: SessionStatus) {
    let status = initial;
    const setPending = vi.fn(() => {
      status = 'pending';
    });
    const renew = vi.fn();
    const timers = new RenewalTimers(
      { status: () => status, setPending } as unknown as SessionState,
      { renewAtRatio: 0.8, pendingRetryMs: 3_000 } as AuthConfig,
      renew,
    );
    return { timers, renew, setPending };
  }

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('renews once at the configured share of the lifetime, counted from the last token', () => {
    const { timers, renew } = setup('authenticated');
    timers.scheduleRenewal(10);
    vi.advanceTimersByTime(5_000);
    timers.scheduleRenewal(10);
    vi.advanceTimersByTime(7_999);
    expect(renew).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('waits at least one second before a renewal', () => {
    const { timers, renew } = setup('authenticated');
    timers.scheduleRenewal(0);
    vi.advanceTimersByTime(999);
    expect(renew).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('doubles the pause at each failure up to the limit, and starts over once stopped', () => {
    const { timers, renew } = setup('pending');
    const expectPause = (ms: number) => {
      renew.mockClear();
      timers.scheduleRetry();
      vi.advanceTimersByTime(ms - 1);
      expect(renew).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(renew).toHaveBeenCalledTimes(1);
    };
    expectPause(2_000);
    expectPause(3_000);
    timers.stopPendingRetry();
    expectPause(2_000);
  });

  it('keeps the retry already planned unless told to replace it', () => {
    const { timers, renew } = setup('pending');
    timers.scheduleRetry(1_000);
    timers.scheduleRetry(100);
    vi.advanceTimersByTime(100);
    expect(renew).not.toHaveBeenCalled();
    timers.scheduleRetry(100, true);
    vi.advanceTimersByTime(100);
    expect(renew).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('does not retry for a session that ended', () => {
    const { timers, renew } = setup('anonymous');
    timers.scheduleRetry(100);
    vi.advanceTimersByTime(100);
    expect(renew).not.toHaveBeenCalled();
  });

  it('keeps a confirmed session through the quiet period, counted from the first drop', () => {
    const { timers, setPending } = setup('authenticated');
    timers.holdSession();
    vi.advanceTimersByTime(QUIET_DROP_MS - 1);
    timers.holdSession();
    expect(setPending).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(setPending).toHaveBeenCalledTimes(1);
  });

  it('marks a session that was not confirmed as pending at once', () => {
    const { timers, setPending } = setup('unknown');
    timers.holdSession();
    expect(setPending).toHaveBeenCalledTimes(1);
  });

  it('renews at once only when a retry is waiting or the session is pending', () => {
    const { timers, renew } = setup('authenticated');
    timers.renewIfWaiting();
    expect(renew).not.toHaveBeenCalled();
    timers.scheduleRetry(1_000);
    timers.renewIfWaiting();
    expect(renew).toHaveBeenCalledTimes(1);

    const pending = setup('pending');
    pending.timers.renewIfWaiting();
    expect(pending.renew).toHaveBeenCalledTimes(1);
  });

  it('leaves no timer behind when stopped', () => {
    const { timers, renew, setPending } = setup('authenticated');
    timers.scheduleRenewal(10);
    timers.scheduleRetry();
    timers.holdSession();
    timers.stopTimers();
    expect(vi.getTimerCount()).toBe(0);
    timers.renewIfWaiting();
    expect(renew).not.toHaveBeenCalled();
    expect(setPending).not.toHaveBeenCalled();
  });
});

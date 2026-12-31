import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DirectPageWatch } from './direct-channel-page';
import { DIRECT_HIDDEN_GRACE_MS, DIRECT_TV_HIDDEN_GRACE_MS } from './direct-channel-timing';

describe('DirectPageWatch', () => {
  let visibility: DocumentVisibilityState;
  let staysAWhile: boolean;
  let graceMs: number;
  let frozenLimitMs: number | null;
  const left = vi.fn();
  const returned = vi.fn();
  let page: DirectPageWatch;

  const show = (state: DocumentVisibilityState) => {
    visibility = state;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  beforeEach(() => {
    vi.useFakeTimers();
    visibility = 'visible';
    staysAWhile = false;
    graceMs = DIRECT_HIDDEN_GRACE_MS;
    frozenLimitMs = null;
    left.mockReset();
    returned.mockReset();
    vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
    page = new DirectPageWatch({
      staysAWhile: () => staysAWhile,
      graceMs: () => graceMs,
      frozenLimitMs: () => frozenLimitMs,
      left,
      returned,
    });
  });

  afterEach(() => {
    page.stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('leaves at once when the channel does not stay', () => {
    page.start();
    show('hidden');
    expect(left).toHaveBeenCalledOnce();
    expect(page.awayForAMoment).toBe(false);
  });

  it('leaves only after the grace when the channel stays', () => {
    staysAWhile = true;
    page.start();
    show('hidden');
    expect(page.awayForAMoment).toBe(true);
    vi.advanceTimersByTime(DIRECT_HIDDEN_GRACE_MS - 1);
    expect(left).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(left).toHaveBeenCalledOnce();
    expect(page.awayForAMoment).toBe(false);
  });

  it('a return within the grace is no resume', () => {
    staysAWhile = true;
    page.start();
    show('hidden');
    show('visible');
    vi.advanceTimersByTime(DIRECT_HIDDEN_GRACE_MS);
    expect(left).not.toHaveBeenCalled();
    expect(returned).toHaveBeenCalledOnce();
    expect(page.takeResumedAt()).toBeNull();
  });

  it('waits for the grace the host gives as the page hides', () => {
    staysAWhile = true;
    graceMs = DIRECT_TV_HIDDEN_GRACE_MS;
    page.start();
    show('hidden');
    graceMs = DIRECT_HIDDEN_GRACE_MS;
    vi.advanceTimersByTime(DIRECT_TV_HIDDEN_GRACE_MS - 1);
    expect(left).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(left).toHaveBeenCalledOnce();
  });

  it('tells a return within the grace from one after it', () => {
    staysAWhile = true;
    page.start();
    show('hidden');
    show('visible');
    expect(returned).toHaveBeenLastCalledWith(true);
    show('hidden');
    vi.advanceTimersByTime(DIRECT_HIDDEN_GRACE_MS);
    show('visible');
    expect(returned).toHaveBeenLastCalledWith(false);
    staysAWhile = false;
    show('hidden');
    show('visible');
    expect(returned).toHaveBeenLastCalledWith(false);
  });

  it('a page frozen past the limit leaves on return, before it tells of it', () => {
    staysAWhile = true;
    graceMs = DIRECT_TV_HIDDEN_GRACE_MS;
    frozenLimitMs = DIRECT_TV_HIDDEN_GRACE_MS;
    page.start();
    show('hidden');
    vi.setSystemTime(Date.now() + DIRECT_TV_HIDDEN_GRACE_MS + 1);
    show('visible');
    expect(left).toHaveBeenCalledOnce();
    expect(returned).toHaveBeenCalledExactlyOnceWith(false);
    expect(left.mock.invocationCallOrder[0]).toBeLessThan(returned.mock.invocationCallOrder[0]!);
    expect(page.takeResumedAt()).not.toBeNull();
    vi.advanceTimersByTime(DIRECT_TV_HIDDEN_GRACE_MS);
    expect(left).toHaveBeenCalledOnce();
  });

  it.each([
    ['up to the limit', DIRECT_TV_HIDDEN_GRACE_MS, DIRECT_TV_HIDDEN_GRACE_MS],
    ['for any time without a limit', null, DIRECT_HIDDEN_GRACE_MS * 10],
  ])('a page frozen %s is still within the grace', (_, limit, away) => {
    staysAWhile = true;
    frozenLimitMs = limit;
    page.start();
    show('hidden');
    vi.setSystemTime(Date.now() + away);
    show('visible');
    expect(left).not.toHaveBeenCalled();
    expect(returned).toHaveBeenCalledExactlyOnceWith(true);
  });

  it('gives the time of the return once, already set when it tells of it', () => {
    let seen: number | null = null;
    returned.mockImplementation(() => (seen = page.takeResumedAt()));
    page.start();
    show('hidden');
    vi.advanceTimersByTime(500);
    const now = performance.now();
    show('visible');
    expect(seen).toBe(now);
    expect(page.takeResumedAt()).toBeNull();
  });

  it('a page that starts hidden resumes when it is shown', () => {
    visibility = 'hidden';
    page.start();
    show('visible');
    expect(page.takeResumedAt()).not.toBeNull();
  });

  it('leaving again forgets the return nobody took', () => {
    page.start();
    show('hidden');
    show('visible');
    show('hidden');
    expect(page.takeResumedAt()).toBeNull();
  });

  it('`pagehide` leaves at once, even within the grace', () => {
    staysAWhile = true;
    page.start();
    show('hidden');
    window.dispatchEvent(new Event('pagehide'));
    expect(left).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(DIRECT_HIDDEN_GRACE_MS);
    expect(left).toHaveBeenCalledOnce();
  });

  it('after `stop` it hears nothing, waits for nothing and forgets the return', () => {
    page.start();
    show('hidden');
    show('visible');
    staysAWhile = true;
    show('hidden');
    left.mockReset();
    returned.mockReset();
    page.stop();
    expect(page.awayForAMoment).toBe(false);
    expect(page.takeResumedAt()).toBeNull();
    vi.advanceTimersByTime(DIRECT_HIDDEN_GRACE_MS);
    show('visible');
    window.dispatchEvent(new Event('pagehide'));
    expect(left).not.toHaveBeenCalled();
    expect(returned).not.toHaveBeenCalled();
  });
});

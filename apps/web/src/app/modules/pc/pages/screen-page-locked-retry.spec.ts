import { signal } from '@angular/core';
import { LOCKED_RETRY_DELAYS_MS } from '../data/screen-connection-state';
import { ScreenPageLockedRetry } from './screen-page-locked-retry';

const [FIRST, SECOND] = LOCKED_RETRY_DELAYS_MS;
const LONGEST = LOCKED_RETRY_DELAYS_MS.at(-1)!;

// The waits, the return to the page and the stop during an attempt are also covered by the screen page spec.
describe('ScreenPageLockedRetry', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function setup() {
    const sources = {
      autoResume: signal(false),
      canOpen: vi.fn(() => true),
      stillLocked: vi.fn(() => true),
      reopen: vi.fn<(monitorId: number | null) => void>(),
    };
    return { ...sources, retry: new ScreenPageLockedRetry(sources) };
  }

  it('asks once, for the monitor on show, after the first wait', () => {
    const { retry, reopen, autoResume } = setup();
    retry.start(3);
    expect(retry.scheduled).toBe(true);
    expect(autoResume()).toBe(true);

    vi.advanceTimersByTime(FIRST - 1);
    expect(reopen).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);

    expect(reopen).toHaveBeenCalledExactlyOnceWith(3);
    expect(retry.scheduled).toBe(false);
    expect(autoResume()).toBe(true);
    vi.advanceTimersByTime(LONGEST * 3);
    expect(reopen).toHaveBeenCalledOnce();
  });

  it('goes through every wait and then repeats the longest one', () => {
    const { retry, reopen } = setup();
    const waits = [...LOCKED_RETRY_DELAYS_MS, LONGEST, LONGEST];

    waits.forEach((wait, attempt) => {
      retry.start(1);
      vi.advanceTimersByTime(wait - 1);
      expect(reopen).toHaveBeenCalledTimes(attempt);
      vi.advanceTimersByTime(1);
      expect(reopen).toHaveBeenCalledTimes(attempt + 1);
    });
  });

  it('keeps a single pending attempt when the PC reports the lock again', () => {
    const { retry, reopen } = setup();
    retry.start(1);
    vi.advanceTimersByTime(FIRST - 1);
    retry.start(1);

    vi.advanceTimersByTime(1);

    expect(reopen).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(LONGEST);
    expect(reopen).toHaveBeenCalledOnce();
  });

  it('does not schedule when no session can be opened', () => {
    const { retry, canOpen, reopen, autoResume } = setup();
    canOpen.mockReturnValue(false);

    retry.start(1);

    expect(retry.scheduled).toBe(false);
    expect(autoResume()).toBe(false);
    vi.advanceTimersByTime(LONGEST);
    expect(reopen).not.toHaveBeenCalled();
  });

  it.each(['canOpen', 'stillLocked'] as const)(
    'gives up without asking when %s turns false during the wait',
    (condition) => {
      const parts = setup();
      parts.retry.start(1);
      parts[condition].mockReturnValue(false);

      vi.advanceTimersByTime(FIRST);

      expect(parts.reopen).not.toHaveBeenCalled();
      expect(parts.retry.scheduled).toBe(false);
      expect(parts.autoResume()).toBe(false);
    },
  );

  it('drops the pending attempt and starts the waits over after a cancel', () => {
    const { retry, reopen, autoResume } = setup();
    retry.start(1);
    vi.advanceTimersByTime(FIRST);
    retry.start(1);

    retry.cancel();

    expect(retry.scheduled).toBe(false);
    expect(autoResume()).toBe(false);
    vi.advanceTimersByTime(SECOND);
    expect(reopen).toHaveBeenCalledOnce();
    retry.start(1);
    vi.advanceTimersByTime(FIRST);
    expect(reopen).toHaveBeenCalledTimes(2);
  });

  it('asks at once on resume, for the locked monitor, even after a cancel', () => {
    const { retry, reopen } = setup();
    retry.start(5);
    retry.cancel();

    retry.resume();
    vi.advanceTimersByTime(0);

    expect(reopen).toHaveBeenCalledExactlyOnceWith(5);
  });

  it('starts the waits from the first one after a resume', () => {
    const { retry, reopen } = setup();
    retry.start(1);
    vi.advanceTimersByTime(FIRST);
    retry.start(1);
    retry.resume();
    vi.advanceTimersByTime(0);
    expect(reopen).toHaveBeenCalledTimes(2);

    retry.start(1);
    vi.advanceTimersByTime(FIRST);

    expect(reopen).toHaveBeenCalledTimes(3);
  });
});

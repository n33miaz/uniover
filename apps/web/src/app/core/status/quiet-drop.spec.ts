import { DropWatch, GrowingRetry, QUIET_DROP_MS, RETRY_PAUSES_MS } from './quiet-drop';

const FIRST_PAUSE = RETRY_PAUSES_MS[0];
const LAST_PAUSE = RETRY_PAUSES_MS[RETRY_PAUSES_MS.length - 1];

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('GrowingRetry', () => {
  it('keeps the try already planned when asked again', () => {
    const run = vi.fn();
    const retry = new GrowingRetry(run);
    retry.plan();
    vi.advanceTimersByTime(FIRST_PAUSE - 1);
    retry.plan();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(LAST_PAUSE * 2);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('repeats the last pause once the pauses stopped growing', () => {
    const run = vi.fn();
    const retry = new GrowingRetry(run);
    for (const pause of RETRY_PAUSES_MS) {
      retry.plan();
      vi.advanceTimersByTime(pause);
    }
    for (let extra = 0; extra < 2; extra++) {
      run.mockClear();
      retry.plan();
      vi.advanceTimersByTime(LAST_PAUSE - 1);
      expect(run).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(run).toHaveBeenCalledTimes(1);
    }
  });
});

describe('DropWatch', () => {
  let drop: DropWatch;

  beforeEach(() => {
    drop = new DropWatch();
  });

  it('waits for the PCs from the moment the server is back, not from the cut', () => {
    drop.trouble();
    vi.advanceTimersByTime(QUIET_DROP_MS - 1);
    drop.back();
    vi.advanceTimersByTime(QUIET_DROP_MS - 1);
    expect(drop.returning).toBe(true);
    vi.advanceTimersByTime(1);
    expect(drop.returning).toBe(false);
  });

  it('a new cut after the server came back starts the wait again at the next return', () => {
    drop.trouble();
    drop.back();
    drop.trouble();
    vi.advanceTimersByTime(QUIET_DROP_MS);
    drop.back();
    expect(drop.returning).toBe(true);
  });

  it('still treats the server as returning after the state is known again', () => {
    drop.trouble();
    drop.settled();
    expect(drop.silent).toBe(false);
    expect(drop.returning).toBe(true);
  });
});

import { TestBed } from '@angular/core/testing';
import { DB_CLOSE_GRACE_MS, waitGrace } from './db-close';

describe('waitGrace', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('holds the close for the whole default grace', async () => {
    const grace = TestBed.inject(DB_CLOSE_GRACE_MS);
    expect(grace).toBeGreaterThan(0);
    const done = vi.fn();
    void waitGrace(grace).then(done);
    await vi.advanceTimersByTimeAsync(grace - 1);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(1);
  });

  it('goes on at once, with no timer, when there is no grace', async () => {
    const wait = waitGrace(0);
    expect(vi.getTimerCount()).toBe(0);
    await expect(wait).resolves.toBeUndefined();
  });
});

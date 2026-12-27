import { NgZone } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PAINT_FALLBACK_MS, WAIT_FOR_PAINT } from './after-paint';

describe('WAIT_FOR_PAINT', () => {
  let done: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    vi.useFakeTimers();
    done = vi.fn<() => void>();
    const waitForPaint = TestBed.inject(WAIT_FOR_PAINT);
    // Angular schedules the next draw through here: held during the request, only `TestBed.tick()` draws.
    const schedule = vi.spyOn(TestBed.inject(NgZone), 'runOutsideAngular');
    schedule.mockReturnValue(() => undefined);
    void waitForPaint().then(done);
    schedule.mockRestore();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('answers as soon as the screen draws and leaves no timer behind', async () => {
    await vi.advanceTimersByTimeAsync(0);
    expect(done).not.toHaveBeenCalled();
    TestBed.tick();
    await vi.advanceTimersByTimeAsync(0);
    expect(done).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('goes on after the fallback time when nothing is drawn', async () => {
    await vi.advanceTimersByTimeAsync(PAINT_FALLBACK_MS - 1);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toHaveBeenCalledTimes(1);
  });
});

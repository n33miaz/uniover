import { TestBed } from '@angular/core/testing';
import { TV_CONFIG } from './tv-config';
import { TvRetry } from './tv-retry';
import { TvStore } from './tv-store';
import { createFakeTvStore } from '../tv-test-kit';

describe('TvRetry', () => {
  afterEach(() => vi.useRealTimers());

  it('closes the turn by time when no ring is there to end it, so later presses are not swallowed', async () => {
    vi.useFakeTimers();
    const store = createFakeTvStore();
    TestBed.configureTestingModule({ providers: [{ provide: TvStore, useValue: store }] });
    const retry = TestBed.inject(TvRetry);
    const { retrySpinMs } = TestBed.inject(TV_CONFIG);

    for (let i = 0; i < 5; i++) retry.press();
    await vi.advanceTimersByTimeAsync(retrySpinMs - 1);
    retry.press();
    expect(store.refresh).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(retrySpinMs);
    expect(retry.spinning()).toBe(false);
    retry.press();
    expect(store.refresh).toHaveBeenCalledTimes(2);
  });
});

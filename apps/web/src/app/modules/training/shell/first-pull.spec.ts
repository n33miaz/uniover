import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import type { ConnectivityService } from '../../../core/connectivity/connectivity.service';
import type { TrainingSync } from '../data/sync/training-sync';
import { awaitingFirstPull, settledAfterFirstPull } from './first-pull';

// Success, a failed extra read and each way out of the wait are covered in `shell-parts.spec.ts`.
describe('the first pull across retries and repeated calls', () => {
  function setup() {
    const error = signal<string | null>(null);
    const lastPullAt = signal<number | null>(null);
    const sync = {
      error,
      lastPullAt,
      firstPassSettled: () => false,
      firstPullWaitExpired: () => false,
      resourcesPulled: () => false,
    } as unknown as TrainingSync;
    const connectivity = { online: () => true } as unknown as ConnectivityService;
    const reload = vi.fn(() => Promise.resolve());
    const settled = TestBed.runInInjectionContext(() =>
      settledAfterFirstPull(sync, connectivity, ['routines'], reload),
    );
    const waiting = () => awaitingFirstPull(sync, connectivity, ['routines']);
    TestBed.tick();
    return { error, lastPullAt, reload, settled, waiting };
  }

  it('waits again when a failed pull is retried, and reads again once the retry succeeds', async () => {
    const { error, lastPullAt, reload, settled, waiting } = setup();

    error.set('network');
    TestBed.tick();
    expect(waiting()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(settled()).toBe(true));

    error.set(null);
    TestBed.tick();
    expect(waiting()).toBe(true);
    expect(reload).toHaveBeenCalledTimes(1);

    lastPullAt.set(1);
    TestBed.tick();
    expect(waiting()).toBe(false);
    expect(reload).toHaveBeenCalledTimes(2);
    expect(settled()).toBe(true);
  });

  it('does not read again for later pulls that nobody waited for', async () => {
    const { lastPullAt, reload, settled } = setup();

    lastPullAt.set(1);
    TestBed.tick();
    await vi.waitFor(() => expect(settled()).toBe(true));

    lastPullAt.set(2);
    TestBed.tick();
    lastPullAt.set(3);
    TestBed.tick();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(settled()).toBe(true);
  });
});

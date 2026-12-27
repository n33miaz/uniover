import { TestBed } from '@angular/core/testing';
import {
  ADB_CLEARED_MS,
  ADB_CLEARED_REASON,
  ADB_DONE_MS,
  TvAdbPermissionNotices,
} from './tv-adb-permission-notices';

describe('TvAdbPermissionNotices', () => {
  const create = (): TvAdbPermissionNotices => TestBed.inject(TvAdbPermissionNotices);

  beforeEach(() => vi.useFakeTimers());

  afterEach(() => vi.useRealTimers());

  it('shows done for a while, counting again from the latest call', () => {
    const notices = create();
    notices.showDone();
    vi.advanceTimersByTime(ADB_DONE_MS - 1);
    notices.showDone();
    vi.advanceTimersByTime(ADB_DONE_MS - 1);
    expect(notices.done()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(notices.done()).toBe(false);
  });

  it('tells about the cleared registration once while the reason repeats', () => {
    const notices = create();
    notices.tellIfCleared('missing', ADB_CLEARED_REASON);
    expect(notices.cleared()).toBe(true);
    vi.advanceTimersByTime(ADB_CLEARED_MS);
    expect(notices.cleared()).toBe(false);
    notices.tellIfCleared('missing', ADB_CLEARED_REASON);
    notices.tellIfCleared(null);
    notices.tellIfCleared('missing', ADB_CLEARED_REASON);
    expect(notices.cleared()).toBe(false);
  });

  it('tells again after the agent reports another state', () => {
    const notices = create();
    notices.tellIfCleared('missing', ADB_CLEARED_REASON);
    vi.advanceTimersByTime(ADB_CLEARED_MS);
    notices.tellIfCleared('granted');
    notices.tellIfCleared('missing', ADB_CLEARED_REASON);
    expect(notices.cleared()).toBe(true);
  });

  it('clears both notices and their timers on reset', () => {
    const notices = create();
    notices.showDone();
    notices.tellIfCleared('missing', ADB_CLEARED_REASON);
    notices.reset();
    expect(notices.done()).toBe(false);
    expect(notices.cleared()).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    notices.tellIfCleared('missing', ADB_CLEARED_REASON);
    expect(notices.cleared()).toBe(true);
  });
});

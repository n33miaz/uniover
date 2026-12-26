import { TestBed } from '@angular/core/testing';

import { COOKIE_UNCERTAIN_MS, REFRESH_MARKER, StorageRefreshMarker } from './refresh-marker';

describe('StorageRefreshMarker', () => {
  // Os arquivos de teste dividem o mesmo `localStorage`: outro arquivo pode ter deixado a marca de renovação armada.
  beforeEach(() => localStorage.clear());

  afterEach(() => {
    localStorage.clear();
    vi.restoreAllMocks();
  });

  it('is set until cleared, and shared through the storage (another page or tab sees it)', () => {
    const marker = new StorageRefreshMarker();
    expect(marker.isSet()).toBe(false);
    marker.set();
    expect(marker.isSet()).toBe(true);
    expect(localStorage.getItem('uniover.refresh-in-flight')).not.toBeNull();
    expect(new StorageRefreshMarker().isSet()).toBe(true);
    marker.clear();
    expect(marker.isSet()).toBe(false);
    expect(localStorage.getItem('uniover.refresh-in-flight')).toBeNull();
    expect(new StorageRefreshMarker().isSet()).toBe(false);
  });

  it('keeps the mark in memory when the storage is blocked (private mode)', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    const marker = new StorageRefreshMarker();
    expect(marker.isSet()).toBe(false);
    marker.set();
    expect(marker.isSet()).toBe(true);
    marker.clear();
    expect(marker.isSet()).toBe(false);
  });

  it('provides a storage backed marker through the injection token', () => {
    const marker = TestBed.inject(REFRESH_MARKER);
    marker.set();
    expect(marker.isSet()).toBe(true);
    expect(new StorageRefreshMarker().isSet()).toBe(true);
    marker.clear();
    expect(marker.isSet()).toBe(false);
  });

  it('keeps a settled mark until the cookie has had time to reach the disk, and no longer', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const marker = new StorageRefreshMarker();
    marker.set();
    marker.settle();
    vi.advanceTimersByTime(COOKIE_UNCERTAIN_MS - 1);
    expect(new StorageRefreshMarker().isSet()).toBe(true);
    expect(new StorageRefreshMarker().isPending()).toBe(false);
    vi.advanceTimersByTime(1);
    expect(marker.isSet()).toBe(false);
    expect(new StorageRefreshMarker().isSet()).toBe(false);
    vi.useRealTimers();
  });

  it('still doubts a settled mark after the clock went back', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    new StorageRefreshMarker().settle();
    vi.setSystemTime(Date.now() - 86_400_000);
    expect(new StorageRefreshMarker().isSet()).toBe(true);
    vi.useRealTimers();
  });

  it('remembers across pages that the proof is what is missing, until an answer comes', () => {
    const marker = new StorageRefreshMarker();
    expect(marker.hasHistory()).toBe(false);
    marker.prove();
    const next = new StorageRefreshMarker();
    expect([next.isProving(), next.isSet(), next.isPending()]).toEqual([true, true, true]);
    marker.settle();
    expect(new StorageRefreshMarker().isProving()).toBe(false);
    expect(new StorageRefreshMarker().hasHistory()).toBe(true);
    marker.clear();
    expect(new StorageRefreshMarker().hasHistory()).toBe(false);
  });

  it.each(['1', 'settled:', 'anything'])('reads %s, left in the storage, as in flight', (value) => {
    localStorage.setItem('uniover.refresh-in-flight', value);
    expect(new StorageRefreshMarker().isSet()).toBe(true);
    expect(new StorageRefreshMarker().isPending()).toBe(true);
  });

  it('lets a settled mark expire when the storage is blocked', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    for (const name of ['getItem', 'setItem'] as const)
      vi.spyOn(Storage.prototype, name).mockImplementation(() => {
        throw new Error('blocked');
      });
    const marker = new StorageRefreshMarker();
    marker.settle();
    expect(marker.isSet()).toBe(true);
    vi.advanceTimersByTime(COOKIE_UNCERTAIN_MS);
    expect(marker.isSet()).toBe(false);
    vi.useRealTimers();
  });
});

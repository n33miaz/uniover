import { DOCUMENT } from '@angular/common';
import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import {
  ADB_DISMISSED_KEY,
  ADB_DISMISS_MS,
  TvAdbPermissionDismissal,
} from './tv-adb-permission-dismissal';
import { TvSelection } from './tv-selection';

const NOW = new Date('2026-01-10T12:00:00Z').getTime();

describe('TvAdbPermissionDismissal', () => {
  const scope = signal<string | null>(null);

  function create(doc?: unknown): TvAdbPermissionDismissal {
    TestBed.configureTestingModule({
      providers: [
        { provide: TvSelection, useValue: { scope } },
        ...(doc ? [{ provide: DOCUMENT, useValue: doc }] : []),
      ],
    });
    return TestBed.inject(TvAdbPermissionDismissal);
  }

  const stored = (): unknown => JSON.parse(localStorage.getItem(ADB_DISMISSED_KEY)!);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    localStorage.clear();
    scope.set(null);
  });

  afterEach(() => {
    localStorage.clear();
    vi.useRealTimers();
  });

  it('is active from the dismissal until 24 h later', () => {
    const dismissal = create();
    expect(dismissal.isActive()).toBe(false);
    dismissal.remember();
    expect(dismissal.isActive()).toBe(true);
    vi.setSystemTime(NOW + ADB_DISMISS_MS - 1);
    expect(dismissal.isActive()).toBe(true);
    vi.setSystemTime(NOW + ADB_DISMISS_MS);
    expect(dismissal.isActive()).toBe(false);
  });

  it('keeps one dismissal per TV, with the default TV under its own key', () => {
    const dismissal = create();
    dismissal.remember();
    scope.set('tv-2');
    expect(dismissal.isActive()).toBe(false);
    vi.setSystemTime(NOW + 1000);
    dismissal.remember();
    expect(stored()).toEqual({ _: NOW, 'tv-2': NOW + 1000 });
  });

  it('ignores a dismissal from the future', () => {
    localStorage.setItem(ADB_DISMISSED_KEY, JSON.stringify({ _: NOW + 1 }));
    expect(create().isActive()).toBe(false);
  });

  it.each(['not json', 'null', '7', '{"_":"yesterday"}'])(
    'reads %s as no dismissal and writes over it',
    (raw) => {
      localStorage.setItem(ADB_DISMISSED_KEY, raw);
      const dismissal = create();
      expect(dismissal.isActive()).toBe(false);
      dismissal.remember();
      expect(stored()).toEqual({ _: NOW });
    },
  );

  it('stays inactive, without throwing, when the storage is blocked', () => {
    const dismissal = create({
      querySelectorAll: () => [],
      defaultView: {
        get localStorage(): Storage {
          throw new Error('blocked');
        },
      },
    });
    expect(() => dismissal.remember()).not.toThrow();
    expect(dismissal.isActive()).toBe(false);
  });
});

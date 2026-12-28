import { TestBed } from '@angular/core/testing';
import {
  FIRST_CONTENT_WATCHDOG_MS,
  PWA_ENABLED,
  PwaUpdateService,
  TAB_LOCK_NAME,
  UPDATE_FLAG_MAX_AGE_MS,
  UPDATE_REFRESHING_KEY,
  UPDATE_WATCHDOG_KEY,
} from './pwa-update.service';

function stubLocks(held: number | null) {
  const locks =
    held === null
      ? undefined
      : {
          request: vi.fn().mockResolvedValue(undefined),
          query: vi.fn().mockResolvedValue({
            held: Array.from({ length: held }, () => ({ name: TAB_LOCK_NAME })),
            pending: [],
          }),
        };
  Object.defineProperty(window.navigator, 'locks', { value: locks, configurable: true });
  return locks as NonNullable<typeof locks>;
}

function stubReload() {
  const reload = vi.fn();
  vi.spyOn(window, 'location', 'get').mockReturnValue({
    ...window.location,
    reload,
  } as Location);
  return reload;
}

describe('PwaUpdateService', () => {
  afterEach(() => {
    Reflect.deleteProperty(window.navigator, 'locks');
    sessionStorage.clear();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  describe('after the reload', () => {
    function boot() {
      TestBed.configureTestingModule({ providers: [{ provide: PWA_ENABLED, useValue: false }] });
      return TestBed.inject(PwaUpdateService);
    }

    it('keeps the skeleton until the first real content and disarms the watchdog', async () => {
      sessionStorage.setItem(UPDATE_REFRESHING_KEY, String(Date.now()));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const service = boot();
      const reload = stubReload();
      expect(service.showSkeleton()).toBe(true);
      // A marca vale para uma recarga só.
      expect(sessionStorage.getItem(UPDATE_REFRESHING_KEY)).toBeNull();

      service.markContentReady();
      expect(service.showSkeleton()).toBe(false);
      await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS * 2);
      expect(reload).not.toHaveBeenCalled();
    });

    it('ignores an old mark and a mark nobody set', () => {
      expect(boot().showSkeleton()).toBe(false);
      TestBed.resetTestingModule();
      sessionStorage.setItem(
        UPDATE_REFRESHING_KEY,
        String(Date.now() - UPDATE_FLAG_MAX_AGE_MS - 1),
      );
      expect(boot().showSkeleton()).toBe(false);
    });

    it('reloads once when no content shows up in time, and then gives up', async () => {
      sessionStorage.setItem(UPDATE_REFRESHING_KEY, String(Date.now()));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      // O último recurso do vigia exige uma aba só.
      stubLocks(1);
      boot();
      const reload = stubReload();
      await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
      expect(reload).toHaveBeenCalledTimes(1);
      expect(sessionStorage.getItem(UPDATE_WATCHDOG_KEY)).not.toBeNull();
      expect(sessionStorage.getItem(UPDATE_REFRESHING_KEY)).not.toBeNull();

      // A recarga trouxe a mesma falta de conteúdo: a segunda vez só libera a tela, sem recarregar.
      TestBed.resetTestingModule();
      const second = boot();
      expect(second.showSkeleton()).toBe(true);
      await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
      expect(second.showSkeleton()).toBe(false);
      expect(reload).toHaveBeenCalledTimes(1);
    });

    it('does nothing when the content arrived before the watchdog fires', async () => {
      sessionStorage.setItem(UPDATE_REFRESHING_KEY, String(Date.now()));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
      const service = boot();
      const reload = stubReload();
      service.markContentReady();
      service.markContentReady();
      await vi.advanceTimersByTimeAsync(FIRST_CONTENT_WATCHDOG_MS);
      expect(reload).not.toHaveBeenCalled();
    });
  });
});

import { PageReload } from './page-reload';
import {
  ENTRY_RELOAD_PAGE_KEY,
  LAST_RELOAD_KEY,
  UPDATE_REFRESHING_KEY,
} from './pwa-update-options';

const NOW = 1_000_000;
const SCRIPTS = ['/main-A.js', '/polyfills-A.js'];

function fakeWindow(address: { pathname?: string; search?: string; hash?: string } = {}) {
  const stored = new Map<string, string>();
  const sessionStorage = {
    getItem: vi.fn((key: string) => stored.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => void stored.set(key, value)),
    removeItem: vi.fn((key: string) => void stored.delete(key)),
  };
  const location = {
    pathname: '/perfil',
    search: '',
    hash: '',
    ...address,
    assign: vi.fn(),
    reload: vi.fn(),
  };
  const history = { state: { id: 7 }, replaceState: vi.fn() };
  const win = { sessionStorage, location, history } as unknown as Window;
  return { win, stored, sessionStorage, location, history };
}

function pageReload(win: Window | null, scripts = SCRIPTS, destroyed = false) {
  const onFailed = vi.fn();
  const page = new PageReload(
    win,
    () => scripts,
    () => destroyed,
    onFailed,
  );
  return { page, onFailed };
}

describe('PageReload', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => vi.useRealTimers());

  describe('target', () => {
    it('goes to the remembered target', () => {
      const { win, location } = fakeWindow();
      const { page } = pageReload(win);

      page.rememberTarget('/tv');
      page.reload();

      expect(location.assign).toHaveBeenCalledExactlyOnceWith('/tv/');
      expect(location.reload).not.toHaveBeenCalled();
    });

    it.each([undefined, '', '//host/tv', '/entrar'])(
      'keeps the previous target when the new one is %j',
      (target) => {
        const { win, location } = fakeWindow();
        const { page } = pageReload(win);

        page.rememberTarget('/tv');
        page.rememberTarget(target);
        page.reload();

        expect(location.assign).toHaveBeenCalledExactlyOnceWith('/tv/');
      },
    );

    it('reloads in place after the target is forgotten', () => {
      const { win, location } = fakeWindow();
      const { page } = pageReload(win);

      page.rememberTarget('/tv');
      page.forgetTarget();
      page.reload();

      expect(location.assign).not.toHaveBeenCalled();
      expect(location.reload).toHaveBeenCalledOnce();
    });
  });

  describe('entryReloadFailed', () => {
    it('is true on a page with the same scripts as the one that reloaded on entry', () => {
      const { win, stored } = fakeWindow();
      pageReload(win).page.reload(true);

      expect(stored.get(ENTRY_RELOAD_PAGE_KEY)).toBe('/main-A.js /polyfills-A.js');
      expect(pageReload(win).page.entryReloadFailed()).toBe(true);
    });

    it('is false on a page with other scripts', () => {
      const { win } = fakeWindow();
      pageReload(win).page.reload(true);

      expect(pageReload(win, ['/main-B.js']).page.entryReloadFailed()).toBe(false);
    });

    it('is false after a later reload that was not on entry', () => {
      const { win, stored } = fakeWindow();
      pageReload(win).page.reload(true);
      pageReload(win).page.reload();

      expect(stored.has(ENTRY_RELOAD_PAGE_KEY)).toBe(false);
      expect(pageReload(win).page.entryReloadFailed()).toBe(false);
    });

    it('is false without a window', () => {
      expect(pageReload(null).page.entryReloadFailed()).toBe(false);
    });

    it('is false when the storage cannot be read', () => {
      const { win, sessionStorage } = fakeWindow();
      sessionStorage.getItem.mockImplementation(() => {
        throw new Error('blocked');
      });

      expect(pageReload(win).page.entryReloadFailed()).toBe(false);
    });
  });

  describe('reload', () => {
    it.each([false, true])('stamps and reloads the current address (on entry: %s)', (onEntry) => {
      const { win, stored, location, history } = fakeWindow();
      const { page, onFailed } = pageReload(win);

      expect(page.running).toBe(false);
      page.reload(onEntry);

      expect(page.running).toBe(true);
      expect(stored.get(UPDATE_REFRESHING_KEY)).toBe(String(NOW));
      expect(stored.get(LAST_RELOAD_KEY)).toBe(String(NOW));
      expect(stored.has(ENTRY_RELOAD_PAGE_KEY)).toBe(onEntry);
      expect(location.reload).toHaveBeenCalledOnce();
      expect(location.assign).not.toHaveBeenCalled();
      expect(history.replaceState).not.toHaveBeenCalled();
      expect(onFailed).not.toHaveBeenCalled();
    });

    it('replaces the address before reloading when only the fragment changes', () => {
      const { win, location, history } = fakeWindow();
      const { page } = pageReload(win);

      page.rememberTarget('/perfil#conta');
      page.reload();

      expect(history.replaceState).toHaveBeenCalledExactlyOnceWith({ id: 7 }, '', '/perfil#conta');
      expect(history.replaceState).toHaveBeenCalledBefore(location.reload);
      expect(location.reload).toHaveBeenCalledOnce();
      expect(location.assign).not.toHaveBeenCalled();
    });

    it('reloads only once', () => {
      const { win, location } = fakeWindow();
      const { page } = pageReload(win);

      page.reload();
      page.reload(true);

      expect(location.reload).toHaveBeenCalledOnce();
    });

    it('does nothing once destroyed', () => {
      const { win, stored, location } = fakeWindow();
      const { page, onFailed } = pageReload(win, SCRIPTS, true);

      page.reload(true);

      expect(page.running).toBe(false);
      expect(stored.size).toBe(0);
      expect(location.reload).not.toHaveBeenCalled();
      expect(onFailed).not.toHaveBeenCalled();
    });

    it('still reloads when the entry mark cannot be stored', () => {
      const { win, sessionStorage, location } = fakeWindow();
      sessionStorage.setItem.mockImplementation(() => {
        throw new Error('quota');
      });
      const { page, onFailed } = pageReload(win);

      page.reload(true);

      expect(location.reload).toHaveBeenCalledOnce();
      expect(onFailed).not.toHaveBeenCalled();
    });

    it('reports a failure without a window', () => {
      const { page, onFailed } = pageReload(null);

      page.reload();

      expect(onFailed).toHaveBeenCalledOnce();
      expect(page.running).toBe(false);
    });

    it('drops the refreshing mark and allows another try when the reload throws', () => {
      const { win, stored, location } = fakeWindow();
      location.reload.mockImplementationOnce(() => {
        throw new Error('refused');
      });
      const { page, onFailed } = pageReload(win);

      page.reload();

      expect(onFailed).toHaveBeenCalledOnce();
      expect(page.running).toBe(false);
      expect(stored.has(UPDATE_REFRESHING_KEY)).toBe(false);

      page.reload();

      expect(location.reload).toHaveBeenCalledTimes(2);
      expect(page.running).toBe(true);
    });
  });
});

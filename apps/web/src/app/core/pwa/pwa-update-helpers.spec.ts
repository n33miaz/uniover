import {
  differsOnlyInFragment,
  guardLeftMs,
  isProtectedCache,
  readStamp,
  removeKey,
  writeStamp,
} from './pwa-update-helpers';

const NOW = Date.UTC(2030, 0, 15, 12, 0, 0);
const KEY = 'synthetic.guard';
const WINDOW_MS = 60_000;

function windowWithStorage(): Window {
  const entries = new Map<string, string>();
  return {
    sessionStorage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => void entries.set(key, value),
      removeItem: (key: string) => void entries.delete(key),
    },
  } as unknown as Window;
}

/** The property itself throws, as when the browser blocks site storage. */
function windowWithBlockedProperty(): Window {
  return {
    get sessionStorage(): Storage {
      throw new DOMException('blocked', 'SecurityError');
    },
  } as unknown as Window;
}

/** The storage object exists, but every call on it throws. */
function windowWithBlockedCalls(): Window {
  const blocked = (): never => {
    throw new DOMException('blocked', 'SecurityError');
  };
  return {
    sessionStorage: { getItem: blocked, setItem: blocked, removeItem: blocked },
  } as unknown as Window;
}

describe('isProtectedCache', () => {
  it.each(['workbox-precache-v2-https://app.invalid/', 'exercise-art'])('protects %s', (name) => {
    expect(isProtectedCache(name)).toBe(true);
  });

  it.each(['api-data', 'pages', 'exercise-art-old', 'old-workbox-precache', ''])(
    'does not protect "%s"',
    (name) => {
      expect(isProtectedCache(name)).toBe(false);
    },
  );
});

describe('differsOnlyInFragment', () => {
  it.each([
    ['/training', '/training#today'],
    ['/training#today', '/training#history'],
    ['/training?day=1#a', '/training?day=1#b'],
    ['/training#today', '/training#'],
    ['/', '#today'],
  ])('is true from %s to %s', (current, target) => {
    expect(differsOnlyInFragment(current, target)).toBe(true);
  });

  it.each([
    ['/training#today', '/training'],
    ['/training', '/videos#today'],
    ['/training?day=1', '/training?day=2#a'],
    ['/training', '/training/#a'],
    // A bare fragment resolves against the root, not against `current`.
    ['/training', '#today'],
  ])('is false from %s to %s', (current, target) => {
    expect(differsOnlyInFragment(current, target)).toBe(false);
  });
});

describe('session storage guards', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('counts the guard down and expires it exactly at the end of the window', () => {
    const win = windowWithStorage();
    writeStamp(win, KEY);

    expect(readStamp(win, KEY)).toBe(NOW);
    expect(guardLeftMs(win, KEY, WINDOW_MS)).toBe(WINDOW_MS);

    vi.setSystemTime(NOW + WINDOW_MS - 1);
    expect(guardLeftMs(win, KEY, WINDOW_MS)).toBe(1);

    vi.setSystemTime(NOW + WINDOW_MS);
    expect(guardLeftMs(win, KEY, WINDOW_MS)).toBe(0);

    vi.setSystemTime(NOW + WINDOW_MS + 1);
    expect(guardLeftMs(win, KEY, WINDOW_MS)).toBe(0);
  });

  it('has no guard before a stamp is written or after it is removed', () => {
    const win = windowWithStorage();
    expect(guardLeftMs(win, KEY, WINDOW_MS)).toBe(0);

    writeStamp(win, KEY);
    removeKey(win, KEY);

    expect(readStamp(win, KEY)).toBeNull();
    expect(guardLeftMs(win, KEY, WINDOW_MS)).toBe(0);
  });

  it.each(['', 'not-a-number', '0', '-1', 'Infinity'])('ignores the stored value "%s"', (value) => {
    const win = windowWithStorage();
    win.sessionStorage.setItem(KEY, value);

    expect(readStamp(win, KEY)).toBeNull();
    expect(guardLeftMs(win, KEY, WINDOW_MS)).toBe(0);
  });

  it.each([
    ['property', windowWithBlockedProperty],
    ['calls', windowWithBlockedCalls],
  ])('degrades to no stamp when the storage %s throws', (_, blockedWindow) => {
    const win = blockedWindow();

    expect(() => writeStamp(win, KEY)).not.toThrow();
    expect(() => removeKey(win, KEY)).not.toThrow();
    expect(readStamp(win, KEY)).toBeNull();
    expect(guardLeftMs(win, KEY, WINDOW_MS)).toBe(0);
  });
});

import { HOT, makeShortcut } from '../tv-test-kit';
import {
  ICONS_CACHE_MAX_CHARS,
  SeenTv,
  TvStateCache,
  tvIconsCacheKey,
  tvIconsStamp,
  tvStateCacheKey,
} from './tv-state-cache';

const ACCOUNT = 'account-a';
const STATE_KEY = tvStateCacheKey(ACCOUNT);
const ICONS_KEY = tvIconsCacheKey(ACCOUNT);
const ICON_A = 'data:image/png;base64,AAAA';
const ICON_B = 'data:image/png;base64,BBBB';

const seen = (overrides: Partial<SeenTv> = {}): SeenTv => ({
  state: HOT,
  seenAt: 1_000,
  shortcuts: [makeShortcut(1, { iconDataUri: ICON_A }), makeShortcut(2)],
  ...overrides,
});
const stored = (key: string) => JSON.parse(localStorage.getItem(key) ?? 'null');
const iconsOf = (value: SeenTv | null) => value?.shortcuts?.map((item) => item.iconDataUri);

describe('tv-state-cache', () => {
  let cache: TvStateCache;

  /** Keeps a list the way the store does: the icons first, then the state that takes their stamp. */
  const keep = (value: SeenTv, tv: string | null = null) => {
    cache.saveIcons(ACCOUNT, value.shortcuts ?? []);
    cache.save(ACCOUNT, tv, value);
  };

  beforeEach(() => {
    localStorage.clear();
    cache = new TvStateCache(document);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  describe('keys and stamp', () => {
    it('gives each account its own keys, with the id encoded', () => {
      expect(tvStateCacheKey('a/b')).toBe('uniover.tv.last-state.a%2Fb');
      expect(tvIconsCacheKey('a/b')).toBe('uniover.tv.app-icons.a%2Fb');
    });

    it('stamps the text with its length and its 32-bit FNV-1a', () => {
      expect(tvIconsStamp('')).toBe('0:811c9dc5');
      expect(tvIconsStamp('a')).toBe('1:e40c292c');
      expect(tvIconsStamp('ab')).not.toBe(tvIconsStamp('ba'));
    });
  });

  describe('state', () => {
    it('reads back what it kept, icons included, in a later visit', () => {
      keep(seen());
      const read = new TvStateCache(document).load(ACCOUNT, null);
      expect(read?.state).toMatchObject(HOT);
      expect(read?.seenAt).toBe(1_000);
      expect(read?.shortcuts?.map((item) => item.id)).toEqual(['s1', 's2']);
      expect(iconsOf(read)).toEqual([ICON_A, null]);
    });

    it('keeps the icons out of the state', () => {
      keep(seen());
      expect(localStorage.getItem(STATE_KEY)).not.toContain('AAAA');
      expect(stored(ICONS_KEY)).toEqual({ s1: ICON_A });
      expect(stored(STATE_KEY).icons).toBe(tvIconsStamp(localStorage.getItem(ICONS_KEY)!));
    });

    it('keeps a state with no list of shortcuts yet', () => {
      cache.save(ACCOUNT, null, seen({ shortcuts: null }));
      expect(cache.load(ACCOUNT, null)).toMatchObject({ seenAt: 1_000, shortcuts: null });
    });

    it('does not bring the link back: it was of the moment it arrived', () => {
      cache.save(ACCOUNT, null, seen({ state: { ...HOT, link: 'ready' } }));
      expect(stored(STATE_KEY).state.link).toBe('ready');
      expect(cache.load(ACCOUNT, null)?.state.link ?? null).toBeNull();
      // The same for a state kept in the shape the API sends it.
      const raw = { ...HOT, link: { version: 1, state: 'ready' } };
      localStorage.setItem(STATE_KEY, JSON.stringify({ state: raw, seenAt: 5 }));
      expect(cache.load(ACCOUNT, null)?.state.link).toBeNull();
    });

    it('never gives the state of another TV or of another account', () => {
      keep(seen(), 'bedroom');
      expect(cache.load(ACCOUNT, 'bedroom')).not.toBeNull();
      expect(cache.load(ACCOUNT, 'kitchen')).toBeNull();
      expect(cache.load(ACCOUNT, null)).toBeNull();
      expect(cache.load('account-b', 'bedroom')).toBeNull();
    });

    it('reads a state kept before there were several TVs as the one of the default TV', () => {
      localStorage.setItem(STATE_KEY, JSON.stringify({ state: HOT, seenAt: 5, shortcuts: [] }));
      expect(cache.load(ACCOUNT, null)?.seenAt).toBe(5);
      expect(cache.load(ACCOUNT, 'bedroom')).toBeNull();
    });

    it.each([
      ['nothing', null],
      ['corrupt text', '{broken'],
      ['an empty value', 'null'],
      ['no state', JSON.stringify({ seenAt: 5 })],
      ['no time', JSON.stringify({ state: HOT })],
    ])('has nothing to give from %s', (_, raw) => {
      if (raw !== null) localStorage.setItem(STATE_KEY, raw);
      expect(cache.load(ACCOUNT, null)).toBeNull();
    });
  });

  describe('icons', () => {
    it('does not write the same icons again, not even in another order', () => {
      const list = [
        makeShortcut(1, { iconDataUri: ICON_A }),
        makeShortcut(2, { iconDataUri: ICON_B }),
      ];
      const write = vi.spyOn(Storage.prototype, 'setItem');
      cache.saveIcons(ACCOUNT, list);
      cache.saveIcons(ACCOUNT, [...list].reverse());
      expect(write).toHaveBeenCalledTimes(1);
      cache.saveIcons(ACCOUNT, list.slice(0, 1));
      expect(write).toHaveBeenCalledTimes(2);
    });

    it('writes the same icons again after the account changed', () => {
      const list = [makeShortcut(1, { iconDataUri: ICON_A })];
      cache.saveIcons(ACCOUNT, list);
      cache.reset();
      cache.saveIcons('account-b', list);
      expect(stored(tvIconsCacheKey('account-b'))).toEqual({ s1: ICON_A });
    });

    it('does not take the stamp of the previous account along', () => {
      cache.saveIcons(ACCOUNT, [makeShortcut(1, { iconDataUri: ICON_A })]);
      cache.reset();
      cache.save('account-b', null, seen());
      expect(stored(tvStateCacheKey('account-b')).icons).toBeNull();
    });

    it('skips the icon that does not fit the cap and keeps the ones that still do', () => {
      cache.saveIcons(ACCOUNT, [
        makeShortcut(1, { iconDataUri: 'x'.repeat(ICONS_CACHE_MAX_CHARS - 10) }),
        makeShortcut(2, { iconDataUri: 'y'.repeat(11) }),
        makeShortcut(3, { iconDataUri: 'z'.repeat(10) }),
      ]);
      expect(Object.keys(stored(ICONS_KEY))).toEqual(['s1', 's3']);
    });

    it('opens without the icons of another list', () => {
      keep(seen());
      localStorage.setItem(ICONS_KEY, JSON.stringify({ s1: ICON_B }));
      expect(iconsOf(cache.load(ACCOUNT, null))).toEqual([null, null]);
    });

    it('opens without icons when their text is corrupt', () => {
      keep(seen());
      const state = stored(STATE_KEY);
      localStorage.setItem(ICONS_KEY, '{broken');
      localStorage.setItem(STATE_KEY, JSON.stringify({ ...state, icons: tvIconsStamp('{broken') }));
      expect(iconsOf(cache.load(ACCOUNT, null))).toEqual([null, null]);
    });

    it('keeps the stamp of the list it read when the state is written again', () => {
      keep(seen());
      const later = new TvStateCache(document);
      const read = later.load(ACCOUNT, null)!;
      later.save(ACCOUNT, null, { ...read, seenAt: 2_000 });
      expect(iconsOf(new TvStateCache(document).load(ACCOUNT, null))).toEqual([ICON_A, null]);
    });
  });

  describe('storage limits', () => {
    it('does not match the icons kept with a list whose icons had no room', () => {
      keep(seen());
      const original = Storage.prototype.setItem;
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
        this: Storage,
        key: string,
        value: string,
      ) {
        if (key === ICONS_KEY) throw new DOMException('full', 'QuotaExceededError');
        original.call(this, key, value);
      });
      keep(seen({ shortcuts: [makeShortcut(1, { package: 'other.app', iconDataUri: ICON_B })] }));
      expect(stored(ICONS_KEY)).toEqual({ s1: ICON_A });
      expect(iconsOf(cache.load(ACCOUNT, null))).toEqual([null]);
    });

    it('tries the icons again after a write that failed', () => {
      const list = [makeShortcut(1, { iconDataUri: ICON_A })];
      vi.spyOn(Storage.prototype, 'setItem').mockImplementationOnce(() => {
        throw new DOMException('full', 'QuotaExceededError');
      });
      cache.saveIcons(ACCOUNT, list);
      expect(localStorage.getItem(ICONS_KEY)).toBeNull();
      cache.saveIcons(ACCOUNT, list);
      expect(stored(ICONS_KEY)).toEqual({ s1: ICON_A });
    });

    it('never fails with the storage blocked or missing', () => {
      const blocked = {
        defaultView: {
          get localStorage(): Storage {
            throw new DOMException('blocked', 'SecurityError');
          },
        },
      } as unknown as Document;
      for (const doc of [blocked, { defaultView: null } as unknown as Document]) {
        cache = new TvStateCache(doc);
        expect(() => keep(seen())).not.toThrow();
        expect(() => cache.discardLegacy()).not.toThrow();
        expect(cache.load(ACCOUNT, null)).toBeNull();
      }
    });
  });

  it('removes only the older keys, with no account', () => {
    keep(seen());
    localStorage.setItem('uniover.tv.last-state', 'old');
    localStorage.setItem('uniover.tv.app-icons', 'old');
    cache.discardLegacy();
    expect(localStorage.getItem('uniover.tv.last-state')).toBeNull();
    expect(localStorage.getItem('uniover.tv.app-icons')).toBeNull();
    expect(cache.load(ACCOUNT, null)).not.toBeNull();
  });
});

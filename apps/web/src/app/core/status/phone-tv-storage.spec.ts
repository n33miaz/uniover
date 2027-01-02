import {
  phoneTvEndsStorageKey,
  phoneTvLinkedByOthers,
  phoneTvsStorageKey,
  readPhoneTvEnds,
  readPhoneTvLinks,
} from './phone-tv-storage';

const ACCOUNT = 'user@one/1';
const LINKS = 'uniover.tv.phone.user%40one%2F1';
const ENDS = 'uniover.tv.phone.until.user%40one%2F1';

/** A page whose storage is there but refuses every read. */
const refusesReads = {
  localStorage: {
    getItem: () => {
      throw new Error('denied');
    },
  },
} as unknown as Window;

/** A page where even reaching for the storage throws, as with site data blocked. */
const refusesStorage = {
  get localStorage(): Storage {
    throw new Error('denied');
  },
} as unknown as Window;

describe('phone TV storage', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('names one key per account for the TVs and another for their ends', () => {
    expect(phoneTvsStorageKey(ACCOUNT)).toBe(LINKS);
    expect(phoneTvEndsStorageKey(ACCOUNT)).toBe(ENDS);
  });

  describe.each([
    { name: 'readPhoneTvLinks', read: readPhoneTvLinks, key: LINKS },
    { name: 'readPhoneTvEnds', read: readPhoneTvEnds, key: ENDS },
  ])('$name', ({ read, key }) => {
    it('reads nothing when nothing is stored', () => {
      expect(read(window, ACCOUNT)).toEqual({});
    });

    it.each(['', '{broken', 'null', '"text"', '7', 'true', '{}', '[]'])(
      'reads nothing when the stored value is %j',
      (raw) => {
        localStorage.setItem(key, raw);

        expect(read(window, ACCOUNT)).toEqual({});
      },
    );

    it('reads nothing without a window', () => {
      expect(read(null, ACCOUNT)).toEqual({});
    });

    it.each([
      { when: 'reading the storage throws', win: refusesReads },
      { when: 'reaching the storage throws', win: refusesStorage },
    ])('reads nothing when $when', ({ win }) => {
      expect(read(win, ACCOUNT)).toEqual({});
    });
  });

  it('reads the TVs of the account, named or only of this phone', () => {
    localStorage.setItem(LINKS, JSON.stringify({ named: 'tv', unnamed: null }));
    localStorage.setItem(phoneTvsStorageKey('other'), JSON.stringify({ foreign: 'theirs' }));

    expect(readPhoneTvLinks(window, ACCOUNT)).toEqual({ named: 'tv', unnamed: null });
  });

  it('keeps the valid TVs beside entries that are neither text nor null', () => {
    localStorage.setItem(
      LINKS,
      JSON.stringify({ number: 7, flag: false, object: { id: 'x' }, list: ['x'], good: 'tv' }),
    );

    expect(readPhoneTvLinks(window, ACCOUNT)).toEqual({ good: 'tv' });
  });

  it('reads the ends of the account', () => {
    localStorage.setItem(ENDS, JSON.stringify({ first: 0, second: 1_800_000_000_000 }));
    localStorage.setItem(phoneTvEndsStorageKey('other'), JSON.stringify({ foreign: 1 }));

    expect(readPhoneTvEnds(window, ACCOUNT)).toEqual({ first: 0, second: 1_800_000_000_000 });
  });

  it('keeps the valid ends beside entries that are not numbers', () => {
    localStorage.setItem(
      ENDS,
      JSON.stringify({ text: '1800000000000', none: null, flag: true, object: {}, good: 5 }),
    );

    expect(readPhoneTvEnds(window, ACCOUNT)).toEqual({ good: 5 });
  });

  describe('phoneTvLinkedByOthers', () => {
    const keep = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));

    it('finds the TV in the other accounts, named or only of this phone', () => {
      keep(phoneTvsStorageKey('other'), { named: 'tv', unnamed: null });

      expect(phoneTvLinkedByOthers(window, 'named', ACCOUNT)).toBe(true);
      expect(phoneTvLinkedByOthers(window, 'unnamed', ACCOUNT)).toBe(true);
      expect(phoneTvLinkedByOthers(window, 'third', ACCOUNT)).toBe(false);
    });

    it('leaves out the account itself, and nobody when there is none', () => {
      keep(LINKS, { named: 'tv' });

      expect(phoneTvLinkedByOthers(window, 'named', ACCOUNT)).toBe(false);
      expect(phoneTvLinkedByOthers(window, 'named', null)).toBe(true);
    });

    it('takes no other entry of the storage for the TVs of an account', () => {
      keep(phoneTvEndsStorageKey('other'), { named: 5 });
      keep('uniover.tv.phone-same.other', { named: 'later' });
      localStorage.setItem(phoneTvsStorageKey('broken'), '{broken');

      expect(phoneTvLinkedByOthers(window, 'named', ACCOUNT)).toBe(false);
    });

    it('finds nobody without a storage to read', () => {
      expect(phoneTvLinkedByOthers(null, 'named', ACCOUNT)).toBe(false);
      expect(phoneTvLinkedByOthers(refusesStorage, 'named', ACCOUNT)).toBe(false);
    });
  });
});

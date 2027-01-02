import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { HomeLastCard, placeIn, CardList, CardPlace } from './home-last-card';

describe('HomeLastCard', () => {
  const LAST_CARD_PREFIX = 'uniover.home.card.v1.';

  function setupService(win: Pick<Window, 'localStorage'> | null = window) {
    const doc = { defaultView: win };
    TestBed.configureTestingModule({
      providers: [HomeLastCard, { provide: DOCUMENT, useValue: doc }],
    });
    return TestBed.inject(HomeLastCard);
  }

  beforeEach(() => {
    localStorage.clear();
    vi.unstubAllGlobals();
  });

  describe('read', () => {
    it('returns null when accountId is null', () => {
      const service = setupService();
      expect(service.read(null)).toBeNull();
    });

    it('reads from localStorage with the correct prefixed key', () => {
      const service = setupService();
      const accountId = 'account-123';
      const cardId = 'card-456';
      localStorage.setItem(LAST_CARD_PREFIX + encodeURIComponent(accountId), cardId);
      expect(service.read(accountId)).toBe(cardId);
    });

    it('uses encodeURIComponent on the accountId', () => {
      const service = setupService();
      const accountId = 'account with spaces & symbols';
      const cardId = 'card-789';
      localStorage.setItem(LAST_CARD_PREFIX + encodeURIComponent(accountId), cardId);
      expect(service.read(accountId)).toBe(cardId);
    });

    it('returns null when the key does not exist in localStorage', () => {
      const service = setupService();
      expect(service.read('non-existent-account')).toBeNull();
    });

    it('swallows localStorage errors and returns null', () => {
      const win = {
        localStorage: {
          getItem: vi.fn(() => {
            throw new Error('Storage quota exceeded');
          }),
          setItem: vi.fn(),
          removeItem: vi.fn(),
          clear: vi.fn(),
          key: vi.fn(),
          length: 0,
        },
      } as Pick<Window, 'localStorage'>;
      const service = setupService(win);
      expect(service.read('account-1')).toBeNull();
    });

    it('returns null when DOCUMENT.defaultView is null', () => {
      const service = setupService(null);
      expect(service.read('account-1')).toBeNull();
    });

    it('returns null when DOCUMENT.defaultView.localStorage is undefined', () => {
      const service = setupService({} as unknown as Window);
      expect(service.read('account-1')).toBeNull();
    });
  });

  describe('write', () => {
    it('does not touch localStorage when accountId is null', () => {
      const service = setupService();
      const setItemSpy = vi.spyOn(localStorage, 'setItem');
      service.write(null, 'card-1');
      expect(setItemSpy).not.toHaveBeenCalled();
    });

    it('writes to localStorage with the correct prefixed key', () => {
      const service = setupService();
      const accountId = 'account-123';
      const cardId = 'card-456';
      service.write(accountId, cardId);
      expect(localStorage.getItem(LAST_CARD_PREFIX + encodeURIComponent(accountId))).toBe(cardId);
    });

    it('uses encodeURIComponent on the accountId', () => {
      const service = setupService();
      const accountId = 'account with spaces & symbols';
      const cardId = 'card-789';
      service.write(accountId, cardId);
      expect(localStorage.getItem(LAST_CARD_PREFIX + encodeURIComponent(accountId))).toBe(cardId);
    });

    it('swallows localStorage errors and does not throw', () => {
      const win = {
        localStorage: {
          setItem: vi.fn(() => {
            throw new Error('Storage quota exceeded');
          }),
          getItem: vi.fn(),
          removeItem: vi.fn(),
          clear: vi.fn(),
          key: vi.fn(),
          length: 0,
        },
      } as Pick<Window, 'localStorage'>;
      const service = setupService(win);
      expect(() => service.write('account-1', 'card-1')).not.toThrow();
    });

    it('does nothing when DOCUMENT.defaultView is null', () => {
      const service = setupService(null);
      expect(() => service.write('account-1', 'card-1')).not.toThrow();
      expect(localStorage.length).toBe(0);
    });

    it('does nothing when DOCUMENT.defaultView.localStorage is undefined', () => {
      const service = setupService({} as unknown as Window);
      expect(() => service.write('account-1', 'card-1')).not.toThrow();
      expect(localStorage.length).toBe(0);
    });
  });
});

describe('placeIn', () => {
  const makeList = (account: string | null, ids: readonly string[]): CardList => ({
    account,
    ids,
  });

  const makePlace = (id: string | null, used: boolean): CardPlace => ({
    id,
    used,
  });

  it('uses remembered card with used: true when present in list and no prior used card', () => {
    const list = makeList('acc-1', ['a', 'b', 'c']);
    const remembered = 'b';
    const result = placeIn(list, undefined, remembered);
    expect(result).toEqual({ id: 'b', used: true });
  });

  it('falls back to first card with used: false when remembered is null', () => {
    const list = makeList('acc-1', ['a', 'b', 'c']);
    const result = placeIn(list, undefined, null);
    expect(result).toEqual({ id: 'a', used: false });
  });

  it('falls back to first card with used: false when remembered is not in list', () => {
    const list = makeList('acc-1', ['a', 'b', 'c']);
    const result = placeIn(list, undefined, 'x');
    expect(result).toEqual({ id: 'a', used: false });
  });

  it('returns null with used: false on empty list when remembered is null', () => {
    const list = makeList('acc-1', []);
    const result = placeIn(list, undefined, null);
    expect(result).toEqual({ id: null, used: false });
  });

  it('returns null with used: false on empty list when remembered not in list', () => {
    const list = makeList('acc-1', []);
    const result = placeIn(list, undefined, 'x');
    expect(result).toEqual({ id: null, used: false });
  });

  it('resets when before.source.account differs from list.account', () => {
    const list = makeList('acc-2', ['x', 'y', 'z']);
    const before = {
      source: makeList('acc-1', ['a', 'b', 'c']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: 'x', used: false });
  });

  it('keeps previously used card when still present in list.ids', () => {
    const list = makeList('acc-1', ['a', 'b', 'c']);
    const before = {
      source: makeList('acc-1', ['a', 'b', 'c']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: 'b', used: true });
  });

  it('picks next remaining card after the removed one when previously used card is gone', () => {
    const list = makeList('acc-1', ['a', 'c', 'd']);
    const before = {
      source: makeList('acc-1', ['a', 'b', 'c', 'd']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: 'c', used: true });
  });

  it('walks backwards through preceding cards when no next card remains', () => {
    const list = makeList('acc-1', ['a', 'b']);
    const before = {
      source: makeList('acc-1', ['a', 'b', 'c']),
      value: makePlace('c', true),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: 'b', used: true });
  });

  it('falls back to first card when no surrounding cards remain', () => {
    const list = makeList('acc-1', ['x']);
    const before = {
      source: makeList('acc-1', ['a', 'b', 'c']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: 'x', used: true });
  });

  it('returns null with used: false when list is empty and previously used card is gone', () => {
    const list = makeList('acc-1', []);
    const before = {
      source: makeList('acc-1', ['a', 'b']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: null, used: false });
  });

  it('keeps used: false when before.value.used is false and remembered is absent', () => {
    const list = makeList('acc-1', ['a', 'b', 'c']);
    const before = {
      source: makeList('acc-1', ['x', 'y']),
      value: makePlace('y', false),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: 'a', used: false });
  });

  it('uses remembered over before.value when before.value.used is false', () => {
    const list = makeList('acc-1', ['a', 'b', 'c']);
    const before = {
      source: makeList('acc-1', ['x', 'y']),
      value: makePlace('y', false),
    };
    const result = placeIn(list, before, 'b');
    expect(result).toEqual({ id: 'b', used: true });
  });

  it('ignores remembered when it is not in list.ids even with prior used card', () => {
    const list = makeList('acc-1', ['a', 'c']);
    const before = {
      source: makeList('acc-1', ['a', 'b', 'c']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, 'b');
    expect(result).toEqual({ id: 'c', used: true });
  });

  it('handles account change with remembered card in new list', () => {
    const list = makeList('acc-2', ['x', 'y', 'z']);
    const before = {
      source: makeList('acc-1', ['a', 'b']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, 'y');
    expect(result).toEqual({ id: 'y', used: true });
  });

  it('handles account change falling back to first card when remembered not in new list', () => {
    const list = makeList('acc-2', ['x', 'y', 'z']);
    const before = {
      source: makeList('acc-1', ['a', 'b']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, 'w');
    expect(result).toEqual({ id: 'x', used: false });
  });

  it('returns used: true when id is not null after fallback', () => {
    const list = makeList('acc-1', ['a']);
    const before = {
      source: makeList('acc-1', ['a', 'b']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: 'a', used: true });
  });

  it('returns used: false when id is null after fallback on empty list', () => {
    const list = makeList('acc-1', []);
    const before = {
      source: makeList('acc-1', ['a', 'b']),
      value: makePlace('b', true),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: null, used: false });
  });

  it('prefers before.value.used over remembered when previously used card is still in list', () => {
    const list = makeList('acc-1', ['a', 'b', 'c']);
    const before = {
      source: makeList('acc-1', ['a', 'b', 'c']),
      value: makePlace('a', true),
    };
    const result = placeIn(list, before, 'c');
    expect(result).toEqual({ id: 'a', used: true });
  });

  it('handles before.value.id being null (no previously used card)', () => {
    const list = makeList('acc-1', ['a', 'b', 'c']);
    const before = {
      source: makeList('acc-1', ['x', 'y']),
      value: makePlace(null, true),
    };
    const result = placeIn(list, before, null);
    expect(result).toEqual({ id: 'a', used: false });
  });

  it('handles before.value.id being null with remembered in list', () => {
    const list = makeList('acc-1', ['a', 'b', 'c']);
    const before = {
      source: makeList('acc-1', ['x', 'y']),
      value: makePlace(null, true),
    };
    const result = placeIn(list, before, 'b');
    expect(result).toEqual({ id: 'b', used: true });
  });
});

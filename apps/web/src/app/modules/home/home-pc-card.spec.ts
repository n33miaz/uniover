import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { PcAvailability, type PcStatus } from '../../core/modules/pc-availability';
import { SessionState } from '../../core/session/session-state';
import { HomePcCard } from './home-pc-card';

const key = (account: string) => `uniover.home.pc.v1.${account}`;

function pcStatus(overrides: Partial<PcStatus> = {}): PcStatus {
  return {
    available: true,
    online: false,
    apps: [],
    capabilities: [],
    volume: null,
    ...overrides,
  };
}

describe('HomePcCard', () => {
  const accountId = signal<string | null>(null);
  const status = signal<PcStatus | null>(null);
  const refresh = vi.fn<() => Promise<boolean>>();

  function create(account: string | null = 'account-a'): HomePcCard {
    accountId.set(account);
    TestBed.configureTestingModule({
      providers: [
        { provide: SessionState, useValue: { accountId } },
        { provide: PcAvailability, useValue: { status, refresh } },
      ],
    });
    return TestBed.inject(HomePcCard);
  }

  /** The API answers with `next` as the state it publishes. */
  function answer(next: PcStatus): void {
    refresh.mockImplementation(async () => {
      status.set(next);
      return true;
    });
  }

  function blockStorage(method: 'getItem' | 'setItem' | 'removeItem'): void {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
  }

  beforeEach(() => {
    localStorage.clear();
    status.set(null);
    refresh.mockReset().mockResolvedValue(false);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  describe('before the API answers', () => {
    it.each([
      ['yes', true],
      ['no', false],
      ['maybe', null],
    ])('reads the remembered value "%s" as %s', (stored, expected) => {
      localStorage.setItem(key('account-a'), stored);

      expect(create().available()).toBe(expected);
    });

    it('is unknown when nothing is remembered', () => {
      expect(create().available()).toBeNull();
    });

    it('does not touch the storage without an account', () => {
      const read = vi.spyOn(Storage.prototype, 'getItem');

      expect(create(null).available()).toBeNull();
      expect(read).not.toHaveBeenCalled();
    });

    it('encodes the account in the storage key', () => {
      localStorage.setItem(key('a%2Fb%20c'), 'yes');

      expect(create('a/b c').available()).toBe(true);
    });

    it('prefers the API state over the memory', () => {
      localStorage.setItem(key('account-a'), 'yes');
      status.set(pcStatus({ available: false }));

      expect(create().available()).toBe(false);
    });
  });

  describe('nearby computers', () => {
    it('is empty without a state or without the field', () => {
      const card = create();
      expect(card.nearby()).toEqual([]);

      status.set(pcStatus());
      expect(card.nearby()).toEqual([]);
    });

    it('lists the names from the last reading', () => {
      status.set(pcStatus({ available: false, nearby: ['Living room'] }));

      expect(create().nearby()).toEqual(['Living room']);
    });
  });

  describe('refresh', () => {
    it.each([
      [true, 'yes'],
      [false, 'no'],
    ])('remembers an answer of available=%s as "%s"', async (available, stored) => {
      const card = create();
      answer(pcStatus({ available }));

      await card.refresh();

      expect(localStorage.getItem(key('account-a'))).toBe(stored);
      status.set(null);
      expect(card.available()).toBe(available);
    });

    it('settles on no computer when the reading fails and nothing is remembered', async () => {
      const card = create();

      await card.refresh();

      expect(card.available()).toBe(false);
      expect(localStorage.getItem(key('account-a'))).toBeNull();
    });

    it('keeps the memory when the reading fails, even with an older state', async () => {
      localStorage.setItem(key('account-a'), 'yes');
      status.set(pcStatus({ available: false }));
      const card = create();

      await card.refresh();

      expect(localStorage.getItem(key('account-a'))).toBe('yes');
      status.set(null);
      expect(card.available()).toBe(true);
    });

    it('remembers nothing when an answer leaves no state', async () => {
      const card = create();
      refresh.mockResolvedValue(true);

      await card.refresh();

      expect(card.available()).toBe(false);
      expect(localStorage.length).toBe(0);
    });

    it('remembers nothing without an account', async () => {
      const card = create(null);
      answer(pcStatus());

      await card.refresh();

      expect(localStorage.length).toBe(0);
      status.set(null);
      expect(card.available()).toBe(false);
    });

    it('ignores an answer that arrives after the account changed', async () => {
      const card = create();
      let finish!: (answered: boolean) => void;
      refresh.mockReturnValue(new Promise<boolean>((resolve) => (finish = resolve)));
      const pending = card.refresh();

      accountId.set('account-b');
      status.set(pcStatus());
      finish(true);
      await pending;

      expect(localStorage.length).toBe(0);
      status.set(null);
      expect(card.available()).toBeNull();
    });

    it('starts over for another account', async () => {
      localStorage.setItem(key('account-b'), 'yes');
      const card = create();
      await card.refresh();
      expect(card.available()).toBe(false);

      accountId.set('account-b');
      expect(card.available()).toBe(true);

      accountId.set('account-c');
      expect(card.available()).toBeNull();
    });
  });

  describe('forget', () => {
    it('drops the memory of the current account only', () => {
      localStorage.setItem(key('account-a'), 'yes');
      localStorage.setItem(key('account-b'), 'yes');
      const card = create();
      expect(card.available()).toBe(true);

      card.forget();

      expect(card.available()).toBeNull();
      expect(localStorage.getItem(key('account-a'))).toBeNull();
      expect(localStorage.getItem(key('account-b'))).toBe('yes');
    });

    it('removes nothing without an account', () => {
      const remove = vi.spyOn(Storage.prototype, 'removeItem');

      create(null).forget();

      expect(remove).not.toHaveBeenCalled();
    });

    it('still forgets when the removal is blocked', () => {
      localStorage.setItem(key('account-a'), 'yes');
      const card = create();
      expect(card.available()).toBe(true);
      blockStorage('removeItem');

      expect(() => card.forget()).not.toThrow();
      expect(card.available()).toBeNull();
    });
  });

  describe('unusable storage', () => {
    it('is unknown when reading is blocked', () => {
      blockStorage('getItem');

      expect(create().available()).toBeNull();
    });

    it('keeps the answer in memory when writing is blocked', async () => {
      blockStorage('setItem');
      const card = create();
      answer(pcStatus());

      await expect(card.refresh()).resolves.toBeUndefined();

      status.set(null);
      expect(card.available()).toBe(true);
    });

    it.each([
      [
        'refused',
        () => {
          throw new DOMException('blocked', 'SecurityError');
        },
      ],
      ['missing', () => null as unknown as Storage],
    ])('works from memory alone when the storage is %s', async (_, open) => {
      vi.spyOn(window, 'localStorage', 'get').mockImplementation(open);
      const card = create();
      expect(card.available()).toBeNull();
      answer(pcStatus());

      await card.refresh();
      status.set(null);
      expect(card.available()).toBe(true);

      card.forget();
      expect(card.available()).toBe(false);
    });
  });
});

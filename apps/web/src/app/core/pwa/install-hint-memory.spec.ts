import {
  INSTALL_HINT_KEY,
  accountPart,
  installHintKey,
  markAdopter,
  mergeMemory,
  readAdopter,
  readMemory,
  readRemoteMemory,
  sameAccountPart,
  sameMemory,
  sane,
  writeMemory,
} from './install-hint-memory';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const NOW = Date.UTC(2026, 5, 1);
const DAY = 24 * 60 * 60 * 1000;

describe('install hint memory', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  describe('storage keys', () => {
    it('keeps the original device key for the root and adds the module name for the others', () => {
      expect(installHintKey('root')).toBe(INSTALL_HINT_KEY);
      expect(installHintKey('treino')).toBe('uniover.install-hint.v1.treino');
    });

    it('gives each account and app its own key, with the account encoded', () => {
      expect(installHintKey('root', ACCOUNT)).toBe(`uniover.install-hint.v2.${ACCOUNT}.root`);
      expect(installHintKey('tv', 'a/b c')).toBe('uniover.install-hint.v2.a%2Fb%20c.tv');
    });
  });

  describe('sane', () => {
    it('accepts an instant up to one day ahead of now and refuses anything later', () => {
      expect(sane(NOW, NOW)).toBe(NOW);
      expect(sane(NOW + DAY, NOW)).toBe(NOW + DAY);
      expect(sane(NOW + DAY + 1, NOW)).toBeUndefined();
    });

    it.each([undefined, null, '1', Number.NaN, Number.POSITIVE_INFINITY])('refuses %s', (value) => {
      expect(sane(value, NOW)).toBeUndefined();
    });
  });

  describe('reading and writing', () => {
    it('reads back what was written, only for the same account and app', () => {
      const memory = { dismissedAt: NOW, never: true, installed: true };
      vi.spyOn(Date, 'now').mockReturnValue(NOW);
      writeMemory('treino', memory, ACCOUNT);

      expect(readMemory('treino', ACCOUNT)).toEqual(memory);
      expect(readMemory('tv', ACCOUNT)).toEqual({});
      expect(readMemory('treino', OTHER)).toEqual({});
      expect(readMemory('treino', null)).toEqual({});
    });

    it('does not store an instant from a clock that is ahead', () => {
      vi.spyOn(Date, 'now').mockReturnValue(NOW);
      writeMemory('root', { dismissedAt: NOW + 2 * DAY, never: true }, null);

      expect(JSON.parse(localStorage.getItem(INSTALL_HINT_KEY)!)).toEqual({ never: true });
    });

    it.each(['not json', 'null', '"text"', '{"never":"yes","dismissedAt":"today","installed":1}'])(
      'treats %s as nothing answered',
      (raw) => {
        localStorage.setItem(INSTALL_HINT_KEY, raw);
        expect(sameMemory(readMemory('root', null), {})).toBe(true);
      },
    );

    it('remembers which account inherited the device memory', () => {
      expect(readAdopter()).toBeNull();
      markAdopter(ACCOUNT);
      expect(readAdopter()).toBe(ACCOUNT);
    });

    it('reads as empty and does not throw when storage is blocked', () => {
      const blocked = () => {
        throw new DOMException('blocked', 'SecurityError');
      };
      vi.spyOn(Storage.prototype, 'getItem').mockImplementation(blocked);
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(blocked);

      expect(readMemory('root', ACCOUNT)).toEqual({});
      expect(readAdopter()).toBeNull();
      expect(() => writeMemory('root', { never: true }, ACCOUNT)).not.toThrow();
      expect(() => markAdopter(ACCOUNT)).not.toThrow();
    });
  });

  describe('merging', () => {
    it('keeps the newest instant and every "yes" from either side, in any order', () => {
      const a = { dismissedAt: NOW, never: true };
      const b = { dismissedAt: NOW + 1, installed: true };
      const merged = { dismissedAt: NOW + 1, never: true, installed: true };

      expect(mergeMemory(a, b)).toEqual(merged);
      expect(mergeMemory(b, a)).toEqual(merged);
    });

    it('keeps the only instant there is', () => {
      expect(mergeMemory({ dismissedAt: NOW }, {}).dismissedAt).toBe(NOW);
      expect(mergeMemory({}, { dismissedAt: NOW }).dismissedAt).toBe(NOW);
      expect(mergeMemory({}, {}).dismissedAt).toBeUndefined();
    });
  });

  describe('what the account knows', () => {
    it('never carries "installed" in either direction', () => {
      const memory = { dismissedAt: NOW, never: true, installed: true };
      vi.spyOn(Date, 'now').mockReturnValue(NOW);

      expect(accountPart(memory)).toEqual({ dismissedAt: NOW, never: true });
      expect(readRemoteMemory(memory)).toEqual({ dismissedAt: NOW, never: true });
      expect(readRemoteMemory(undefined)).toEqual({});
    });

    it('compares "installed" only for the device memory', () => {
      const installed = { dismissedAt: NOW, installed: true };
      const notInstalled = { dismissedAt: NOW };

      expect(sameMemory(installed, notInstalled)).toBe(false);
      expect(sameAccountPart(installed, notInstalled)).toBe(true);
      expect(sameAccountPart(notInstalled, { dismissedAt: NOW, never: true })).toBe(false);
    });
  });
});

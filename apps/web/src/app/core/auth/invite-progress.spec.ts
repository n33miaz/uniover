import { inviteProgress } from './invite-progress';

const KEY = 'uniover.invite-ready';

describe('inviteProgress', () => {
  afterEach(() => sessionStorage.clear());

  it('keeps the module of the invite in the tab', () => {
    inviteProgress.save(window, 'tv');

    expect(sessionStorage.getItem(KEY)).toBe('tv');
    expect(inviteProgress.read(window)).toBe('tv');
  });

  it('keeps an invite without a module as an empty value, not as absent', () => {
    inviteProgress.save(window, null);

    expect(sessionStorage.getItem(KEY)).toBe('');
    expect(inviteProgress.read(window)).toBe('');
  });

  it('reads null when no invite was accepted in the tab', () => {
    expect(inviteProgress.read(window)).toBeNull();
  });

  it('forgets the invite on clear and leaves other keys alone', () => {
    sessionStorage.setItem('other', 'kept');
    inviteProgress.save(window, 'tv');

    inviteProgress.clear(window);

    expect(inviteProgress.read(window)).toBeNull();
    expect(sessionStorage.getItem('other')).toBe('kept');
  });

  it('does nothing without a window', () => {
    expect(() => inviteProgress.save(null, 'tv')).not.toThrow();
    expect(() => inviteProgress.clear(null)).not.toThrow();
    expect(inviteProgress.read(null)).toBeNull();
  });

  it.each(['QuotaExceededError', 'SecurityError'])('does not throw on %s from storage', (name) => {
    const fail = vi.fn(() => {
      throw new DOMException('blocked', name);
    });
    const win = {
      sessionStorage: { setItem: fail, getItem: fail, removeItem: fail },
    } as unknown as Window;

    expect(() => inviteProgress.save(win, 'tv')).not.toThrow();
    expect(inviteProgress.read(win)).toBeNull();
    expect(() => inviteProgress.clear(win)).not.toThrow();
    expect(fail).toHaveBeenCalledTimes(3);
  });

  it('does not throw when reaching the storage itself is denied', () => {
    const win = {
      get sessionStorage(): Storage {
        throw new DOMException('denied', 'SecurityError');
      },
    } as unknown as Window;

    expect(() => inviteProgress.save(win, 'tv')).not.toThrow();
    expect(inviteProgress.read(win)).toBeNull();
    expect(() => inviteProgress.clear(win)).not.toThrow();
  });
});

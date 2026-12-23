import { TestBed } from '@angular/core/testing';
import { SignOutMark } from './sign-out-mark';

const KEY = 'uniover.sign-out-pending';

describe('SignOutMark', () => {
  // Os arquivos de teste dividem o mesmo `localStorage`.
  beforeEach(() => localStorage.clear());

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });

  const mark = () => TestBed.inject(SignOutMark);

  it('survives the page and says nothing about who left', () => {
    mark().set();
    expect(mark().pending()).toBe(true);
    expect({ ...localStorage }).toEqual({ [KEY]: '1' });

    TestBed.resetTestingModule();
    expect(mark().isSet()).toBe(true);
    expect(mark().pending()).toBe(true);

    mark().clear();
    expect(mark().isSet()).toBe(false);
    expect(mark().pending()).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it('follows what another tab does with it', () => {
    localStorage.setItem(KEY, '1');
    expect(mark().isSet()).toBe(true);

    localStorage.removeItem(KEY);
    // The answer to a request is read on the spot; the screen follows with the browser's notice.
    expect(mark().isSet()).toBe(false);
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    expect(mark().pending()).toBe(false);

    localStorage.setItem(KEY, '1');
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    expect(mark().pending()).toBe(true);

    localStorage.clear();
    window.dispatchEvent(new StorageEvent('storage', { key: null }));
    expect(mark().pending()).toBe(false);
  });

  it('lives in the memory of the page when the storage is blocked (private mode)', () => {
    for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
      vi.spyOn(Storage.prototype, method).mockImplementation(() => {
        throw new Error('blocked');
      });
    }
    expect(mark().isSet()).toBe(false);
    mark().set();
    expect(mark().isSet()).toBe(true);
    mark().clear();
    expect(mark().isSet()).toBe(false);
  });
});

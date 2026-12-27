import { TestBed } from '@angular/core/testing';
import { UPDATE_TAP_NOTICE_KEY } from './pwa-update-helpers';
import { PWA_ENABLED, SHOW_UPDATE_NOTICE } from './pwa-update-options';

// The notice turned on by the stored '1' is covered in update-banner.spec.ts.
describe('defaults of the update options', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.removeItem(UPDATE_TAP_NOTICE_KEY);
  });

  it('keeps the service worker off in development mode', () => {
    expect(TestBed.inject(PWA_ENABLED)).toBe(false);
  });

  it.each(['0', 'true', ''])('keeps the update notice off with "%s" stored', (value) => {
    localStorage.setItem(UPDATE_TAP_NOTICE_KEY, value);
    expect(TestBed.inject(SHOW_UPDATE_NOTICE)).toBe(false);
  });

  it('keeps the update notice off when the browser blocks the storage', () => {
    const getItem = vi.fn(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    vi.stubGlobal('localStorage', { getItem });
    expect(TestBed.inject(SHOW_UPDATE_NOTICE)).toBe(false);
    expect(getItem).toHaveBeenCalledWith(UPDATE_TAP_NOTICE_KEY);
  });
});

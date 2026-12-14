import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TvApi } from './tv-api';
import { TvPrefs, tvLayoutCacheKey, tvPrefsStorageKey } from './tv-prefs';
import { TvSelection } from './tv-selection';
import { TvSummary } from './tv-types';

const TV: TvSummary = {
  id: 'test-tv',
  name: 'TV',
  isDefault: true,
  agentSlug: null,
  kind: 'android',
  online: true,
  capabilities: [],
};
const ACCOUNT = 'test-account';
const CACHE = tvLayoutCacheKey(TV.id);
const PENDING = 'uniover.tv.layout.pending.test-tv';

describe('TV layout migration', () => {
  const api = {
    layout: vi.fn(),
    seedLayout: vi.fn(),
    saveLayout: vi.fn(),
  };

  function open(role: 'owner' | 'guest'): TvPrefs {
    TestBed.configureTestingModule({ providers: [{ provide: TvApi, useValue: api }] });
    TestBed.inject(SessionState).setUser({
      id: ACCOUNT,
      email: 'test@example.com',
      displayName: 'Test',
      role,
    });
    const prefs = TestBed.inject(TvPrefs);
    TestBed.inject(TvSelection).setTvs([TV]);
    TestBed.tick();
    return prefs;
  }

  beforeEach(() => {
    localStorage.clear();
    vi.resetAllMocks();
    api.layout.mockResolvedValue(null);
    api.seedLayout.mockImplementation(async (_id, layout) => layout);
  });

  afterEach(() => localStorage.clear());

  it('restores default media and channel keys when the server confirms there is no shared layout', async () => {
    const layout = JSON.stringify({ showMedia: false, showChannel: false });
    localStorage.setItem(CACHE, layout);
    localStorage.setItem(PENDING, layout);
    localStorage.setItem(tvPrefsStorageKey(ACCOUNT), JSON.stringify({ vibration: false }));

    const prefs = open('guest');
    expect(prefs.showMedia()).toBe(false);
    await vi.waitFor(() => {
      expect(prefs.showMedia()).toBe(true);
      expect(prefs.showChannel()).toBe(true);
      expect(localStorage.getItem(CACHE)).toBeNull();
    });
    expect(prefs.vibration()).toBe(false);
    expect(localStorage.getItem(PENDING)).toBe(layout);
    expect(api.seedLayout).not.toHaveBeenCalled();
    expect(api.saveLayout).not.toHaveBeenCalled();
  });

  it('retains the cached layout when the server cannot be reached', async () => {
    const cache = JSON.stringify({ showMedia: false, showChannel: false });
    localStorage.setItem(CACHE, cache);
    api.layout.mockRejectedValue(new Error('Offline'));

    const prefs = open('guest');
    await vi.waitFor(() => expect(api.layout).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));
    expect(prefs.showMedia()).toBe(false);
    expect(prefs.showChannel()).toBe(false);
    expect(localStorage.getItem(CACHE)).toBe(cache);
  });

  it('replays an older pending owner layout with defaults for the missing fields', async () => {
    localStorage.setItem(PENDING, JSON.stringify({ showMedia: false, extraKeys: ['GUIDE'] }));
    api.layout.mockResolvedValue({ showMedia: false, extraKeys: ['GUIDE'] });
    api.saveLayout.mockResolvedValue({});

    const prefs = open('owner');
    await vi.waitFor(() => expect(localStorage.getItem(PENDING)).toBeNull());
    expect(api.saveLayout).toHaveBeenCalledWith(TV.id, {
      name: '',
      buttonSize: 'comfortable',
      showMedia: false,
      showChannel: true,
      startPage: 'last',
      padSpeed: 'normal',
      pillLayout: 'sides',
      extraKeys: ['GUIDE'],
      dismissedSuggestions: [],
    });
    expect(prefs.showMedia()).toBe(false);
    expect(prefs.showChannel()).toBe(true);
    expect(prefs.showNumbers()).toBe(false);
    expect(prefs.showTouchpad()).toBe(false);
  });

  it('ignores an older read that settles after a newer one', async () => {
    let settleOld: (value: unknown) => void = () => undefined;
    let settleNew: (value: unknown) => void = () => undefined;
    api.layout
      .mockReturnValueOnce(new Promise((resolve) => (settleOld = resolve)))
      .mockReturnValueOnce(new Promise((resolve) => (settleNew = resolve)));

    const prefs = open('guest');
    TestBed.inject(TvSelection).setTvs([{ ...TV }]);
    TestBed.tick();
    await vi.waitFor(() => expect(api.layout).toHaveBeenCalledTimes(2));

    settleNew({ name: 'Sala', showMedia: false });
    await vi.waitFor(() => expect(prefs.name()).toBe('Sala'));
    settleOld(null);
    await new Promise((resolve) => setTimeout(resolve));
    expect(prefs.name()).toBe('Sala');
    expect(localStorage.getItem(CACHE)).not.toBeNull();
  });
});

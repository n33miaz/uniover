import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { makeTv } from '../tv-test-kit';
import { TvApi } from './tv-api';
import { TvPrefs, tvLayoutCacheKey, tvPrefsStorageKey } from './tv-prefs';
import { TvSelection } from './tv-selection';

const PHONE = makeTv('phone:n1', { appOnly: true, agentSlug: null });
const SALA = makeTv('sala', { appOnly: true, agentSlug: null });

describe('TvPrefs when a TV of the phone enters the account', () => {
  const api = {
    layout: vi.fn<(tvId: string) => Promise<unknown>>(),
    seedLayout: vi.fn(async (_tvId: string, value: unknown) => value),
    saveLayout: vi.fn(async (_tvId: string, value: unknown) => value),
  };
  let prefs: TvPrefs;
  let selection: TvSelection;

  const settle = async () => {
    TestBed.tick();
    for (let i = 0; i < 40; i++) await Promise.resolve();
  };
  const mount = async (role: 'owner' | 'guest') => {
    localStorage.clear();
    for (const fn of Object.values(api)) fn.mockClear();
    api.layout.mockResolvedValue(null);
    TestBed.configureTestingModule({ providers: [{ provide: TvApi, useValue: api }] });
    TestBed.inject(SessionState).setUser({
      id: '1',
      email: '1@example.com',
      displayName: '1',
      role,
    });
    selection = TestBed.inject(TvSelection);
    prefs = TestBed.inject(TvPrefs);
    selection.setTvs([PHONE]);
    await settle();
    prefs.set({ name: 'Sala nova', buttonSize: 'large', vibration: false });
    prefs.flush();
    await settle();
  };
  const enter = (fresh: boolean) => {
    prefs.move('phone:n1', 'sala', fresh);
    selection.replace('phone:n1', SALA);
  };
  const chosen = () => [prefs.name(), prefs.buttonSize(), prefs.vibration()];

  afterEach(() => localStorage.clear());

  it.each(['owner', 'guest'] as const)('keeps every choice in sight, for the %s', async (role) => {
    await mount(role);
    enter(true);
    expect(chosen()).toEqual(['Sala nova', 'large', false]);
    await settle();
    expect(chosen()).toEqual(['Sala nova', 'large', false]);
    expect(localStorage.getItem(tvPrefsStorageKey('1', 'phone:n1'))).toBeNull();
    expect(localStorage.getItem(tvLayoutCacheKey('phone:n1'))).toBeNull();
  });

  it('sends the layout to the account, where the other phones read it', async () => {
    await mount('owner');
    enter(true);
    await settle();
    expect(api.saveLayout).toHaveBeenLastCalledWith(
      'sala',
      expect.objectContaining({ name: 'Sala nova', buttonSize: 'large' }),
    );
  });

  it.each([
    [false, 'pc'],
    [true, null],
  ])('a joined record leaves its choices to the TV that stays (default: %s)', async (main, key) => {
    await mount('guest');
    prefs.move('phone:n1', 'pc', false, main);
    selection.replace('phone:n1', makeTv('pc', { isDefault: main }));
    expect(chosen()).toEqual(['Sala nova', 'large', false]);
    expect(localStorage.getItem(tvPrefsStorageKey('1', key))).toContain('Sala nova');
    expect(localStorage.getItem(tvPrefsStorageKey('1', 'phone:n1'))).toBeNull();
  });

  it.each([
    [false, 'pc'],
    [true, null],
  ])('and never writes over the ones of that TV (default: %s)', async (main, key) => {
    await mount('guest');
    const own = JSON.stringify({ name: 'Do PC' });
    localStorage.setItem(tvPrefsStorageKey('1', key), own);
    prefs.move('phone:n1', 'pc', false, main);
    selection.replace('phone:n1', makeTv('pc', { isDefault: main }));
    expect(localStorage.getItem(tvPrefsStorageKey('1', key))).toBe(own);
    expect(prefs.name()).toBe('Do PC');
  });

  it('a TV the account already had keeps the layout it has', async () => {
    await mount('owner');
    const kept = { name: 'Da conta', buttonSize: 'compact' };
    api.layout.mockResolvedValue(kept);
    api.saveLayout.mockClear();
    enter(false);
    await settle();
    expect(prefs.name()).toBe('Da conta');
    expect(prefs.vibration()).toBe(false);
    expect(api.saveLayout).not.toHaveBeenCalled();
  });
});

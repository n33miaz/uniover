import { TvPersonalLocal, tvPrefsStorageKey } from './tv-personal-local';

describe('TvPersonalLocal', () => {
  let changes: number;
  let local: TvPersonalLocal;

  beforeEach(() => {
    localStorage.clear();
    changes = 0;
    local = new TvPersonalLocal(localStorage, () => changes++);
  });

  it('keeps the choices of each account and tv apart', () => {
    local.write('alice', null, { name: 'Sala' });
    local.write('alice', 'tv-2', { name: 'Quarto' });

    expect(local.read('alice', null)).toEqual({ name: 'Sala' });
    expect(local.read('alice', 'tv-2')).toEqual({ name: 'Quarto' });
    expect(local.read('bob', null)).toEqual({});
    expect(changes).toBe(2);
  });

  it('returns only known choices, each with a valid value', () => {
    localStorage.setItem(
      tvPrefsStorageKey('alice'),
      JSON.stringify({ vibration: false, buttonSize: 'unknown', other: 1 }),
    );

    const read = local.read('alice', null);

    expect(Object.keys(read).sort()).toEqual(['buttonSize', 'vibration']);
    expect(read.vibration).toBe(false);
    expect(read.buttonSize).not.toBe('unknown');
  });

  it('ignores stored content that is not an object', () => {
    for (const raw of ['{', '[]', 'null', '1']) {
      localStorage.setItem(tvPrefsStorageKey('alice'), raw);
      expect(local.read('alice', null)).toEqual({});
    }
  });

  it('removes the choices of one tv only', () => {
    local.write('alice', null, { name: 'Sala' });
    local.write('alice', 'tv-2', { name: 'Quarto' });

    local.remove('alice', 'tv-2');

    expect(local.read('alice', 'tv-2')).toEqual({});
    expect(local.read('alice', null)).toEqual({ name: 'Sala' });
    expect(changes).toBe(3);
  });

  it('remembers the last tv of each account without reporting a change', () => {
    local.writeLast('alice', 'tv-2', false);

    expect(local.readLast('alice')).toEqual({ id: 'tv-2', isDefault: false });
    expect(local.readLast('bob')).toBeNull();
    expect(local.readLast(null)).toBeNull();
    expect(changes).toBe(0);
  });

  it('stores nothing without an account', () => {
    local.write(null, null, { name: 'Sala' });
    local.remove(null, null);

    expect(localStorage.length).toBe(0);
    expect(changes).toBe(0);
  });

  it('works without storage', () => {
    const blocked = new TvPersonalLocal(null, () => undefined);
    blocked.write('alice', null, { name: 'Sala' });
    blocked.writeLast('alice', 'tv-2', false);

    expect(blocked.read('alice', null)).toEqual({});
    expect(blocked.readLast('alice')).toBeNull();
  });
});

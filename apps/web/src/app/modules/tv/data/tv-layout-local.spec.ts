import { TvLayoutLocal, tvLayoutCacheKey, tvLayoutPendingKey } from './tv-layout-local';
import { layoutOf, parsePrefs } from './tv-prefs-value';

describe('TvLayoutLocal', () => {
  const base = layoutOf(parsePrefs({ name: 'Sala' }));
  let changes: number;
  let local: TvLayoutLocal;

  beforeEach(() => {
    localStorage.clear();
    changes = 0;
    local = new TvLayoutLocal(localStorage, () => changes++);
  });

  it('lays the pending edits over the cached layout for the owner only', () => {
    local.writeBase('a', base);
    local.writeEdits('a', { name: 'Quarto' });

    expect(local.readBase('a', 'owner')?.name).toBe('Quarto');
    expect(local.readBase('a', 'guest')?.name).toBe('Sala');
    expect(changes).toBe(2);
  });

  it('keeps edits that changed after they were sent', () => {
    local.writeEdits('a', { name: 'Quarto' });

    local.clearEdits('a', { name: 'Sala' });
    expect(local.readEdits('a')).toEqual({ name: 'Quarto' });

    local.clearEdits('a', { name: 'Quarto' });
    expect(local.readEdits('a')).toBeNull();
    expect(localStorage.getItem(tvLayoutPendingKey('a'))).toBeNull();
  });

  it('removes the cached layout when there is none', () => {
    local.writeBase('a', base);
    local.writeBase('a', null);

    expect(localStorage.getItem(tvLayoutCacheKey('a'))).toBeNull();
    expect(local.readBase('a', 'owner')).toBeNull();
  });

  it('keeps pending edits in memory without storage', () => {
    const blocked = new TvLayoutLocal(null, () => undefined);
    blocked.writeEdits('a', { name: 'Quarto' });
    expect(blocked.readEdits('a')).toEqual({ name: 'Quarto' });

    blocked.forgetEdits('a');
    expect(blocked.readEdits('a')).toBeNull();
  });
});

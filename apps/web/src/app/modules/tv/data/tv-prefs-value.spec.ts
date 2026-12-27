import {
  LAYOUT_KEYS,
  TV_NAME_MAX,
  TV_PERSONAL_KEYS,
  TV_PREFS_DEFAULTS,
  layoutOf,
  parsePrefs,
  personalOnly,
  pickLayout,
  sameAsDefaults,
} from './tv-prefs-value';

describe('TV preference values', () => {
  it('replaces each invalid stored field with its default and keeps the valid ones', () => {
    const value = parsePrefs({
      name: 'x'.repeat(TV_NAME_MAX + 5),
      buttonSize: 'huge',
      showMedia: false,
      dismissedSuggestions: ['a', 'a', '', 3],
    });

    expect(value.name).toBe('x'.repeat(TV_NAME_MAX));
    expect(value.buttonSize).toBe(TV_PREFS_DEFAULTS.buttonSize);
    expect(value.showMedia).toBe(false);
    expect(value.dismissedSuggestions).toEqual(['a']);
    expect(parsePrefs(null)).toEqual(TV_PREFS_DEFAULTS);
  });

  it('keeps personal choices out of the shared layout', () => {
    for (const key of TV_PERSONAL_KEYS) {
      expect(LAYOUT_KEYS).not.toContain(key);
      expect(layoutOf(TV_PREFS_DEFAULTS)).not.toHaveProperty(key);
    }
    expect(personalOnly({ name: 'Sala', vibration: false })).toEqual({ vibration: false });
    expect(pickLayout(layoutOf(TV_PREFS_DEFAULTS), ['padSpeed'])).toEqual({ padSpeed: 'normal' });
  });

  it('ignores the nickname when comparing with the defaults', () => {
    expect(sameAsDefaults({ ...TV_PREFS_DEFAULTS, name: 'Sala' })).toBe(true);
    expect(sameAsDefaults({ ...TV_PREFS_DEFAULTS, showTouchpad: true })).toBe(false);
  });
});

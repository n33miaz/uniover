import type { PcShortcut, ShortcutGroup } from '../data/pc-shortcuts';
import { remoteButtonIcon } from './remote-icons';
import { GROUP_ICON, shortcutIcon } from './shortcut-icons';

const shortcut = (id: string, group: ShortcutGroup): PcShortcut => ({
  id,
  group,
  action: { kind: 'lock' },
});

const GROUPS: readonly ShortcutGroup[] = ['edit', 'window', 'system', 'browser', 'video', 'slides'];

describe('shortcutIcon', () => {
  const dedicated: readonly [string, ShortcutGroup, string][] = [
    ['copy', 'edit', 'M9 4h10v12H9zM5 8v12h10'],
    ['lock', 'system', 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3'],
    ['slides-next', 'slides', 'M9 5l7 7-7 7'],
    ['video-fullscreen', 'video', 'M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5'],
  ];

  for (const [id, group, path] of dedicated) {
    it(`draws the dedicated icon of "${id}"`, () => {
      expect(shortcutIcon(shortcut(id, group))).toBe(path);
    });
  }

  it('reuses the remote button icon when the shortcut has none of its own', () => {
    const remote = remoteButtonIcon('reload');

    expect(remote).toBeDefined();
    expect(remote).not.toBe(GROUP_ICON.browser);
    expect(shortcutIcon(shortcut('reload', 'browser'))).toBe(remote!);
  });

  for (const group of GROUPS) {
    it(`falls back to the "${group}" group icon for an id without a drawing`, () => {
      expect(remoteButtonIcon('unknown-shortcut')).toBeUndefined();
      expect(shortcutIcon(shortcut('unknown-shortcut', group))).toBe(GROUP_ICON[group]);
    });
  }
});

describe('GROUP_ICON', () => {
  it('has a non-empty SVG path for every group', () => {
    expect(Object.keys(GROUP_ICON).sort()).toEqual([...GROUPS].sort());

    for (const path of Object.values(GROUP_ICON)) {
      expect(path).toMatch(/^M[\d\s.,A-Za-z-]+$/);
    }
  });
});

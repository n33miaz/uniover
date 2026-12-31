import { signal } from '@angular/core';
import type { TvShortcut } from '../../data/tv-types';
import { LivreDerived } from './livre-derived';
import { DEFAULT_LIVRE_CONFIG, LivreApp, LivreConfig, TvLivreView } from './livre-types';

const APPS: readonly LivreApp[] = [
  { package: 'com.example.zulu', factory: false, disabled: false },
  { package: 'com.example.alpha', factory: false, disabled: false },
  { package: 'com.example.vendor', factory: true, disabled: false },
  { package: 'com.example.off', factory: false, disabled: true },
];

function view(overrides: Partial<TvLivreView> = {}): TvLivreView {
  return {
    available: true,
    supported: true,
    installed: true,
    version: '1.0.0',
    publishedVersion: null,
    isHome: false,
    factoryLauncher: null,
    disabledPackages: [],
    apps: APPS,
    stateAt: '2026-10-31T12:00:00Z',
    config: DEFAULT_LIVRE_CONFIG,
    hasPhoto: false,
    revision: 0,
    extended: false,
    launcherLevel: null,
    applyDeferred: false,
    notice: null,
    ...overrides,
  };
}

function shortcut(packageName: string, overrides: Partial<TvShortcut> = {}): TvShortcut {
  return {
    package: packageName,
    position: 1,
    customLabel: null,
    tvLabel: null,
    iconDataUri: null,
    enabled: true,
    installed: true,
    ...overrides,
  } as TvShortcut;
}

function draftWith(apps: Partial<LivreConfig['apps']> = {}): LivreConfig {
  return { ...DEFAULT_LIVRE_CONFIG, apps: { ...DEFAULT_LIVRE_CONFIG.apps, ...apps } };
}

function setup() {
  const sources = {
    view: signal<TvLivreView | null>(null),
    draft: signal<LivreConfig | null>(null),
    shortcuts: signal<readonly TvShortcut[]>([]),
    shortcutsCurrent: signal(true),
    unapplied: signal(false),
    staleUpdate: signal<{ readonly published: string | null } | null>(null),
  };
  return { sources, derived: new LivreDerived(sources) };
}

const packages = (rows: readonly { readonly package: string }[]) => rows.map((row) => row.package);

describe('LivreDerived', () => {
  it('answers with nothing before the TV state is read', () => {
    const { derived } = setup();

    expect(derived.quickSleep()).toBe(false);
    expect(derived.launcherExtras()).toBe(false);
    expect(derived.updateAvailable()).toBe(false);
    expect(derived.canUse()).toBe(false);
    expect(derived.block()).toBeNull();
    expect(derived.restoreVisible()).toBe(false);
    expect(derived.groups()).toEqual({ chosen: [], others: [], factory: [] });
    expect(derived.controlApps()).toEqual([]);
    expect(derived.canUseControlApps()).toBe(false);
    expect(derived.preview()).toEqual([]);
    expect(derived.dirty()).toBe(false);
    expect(derived.pending()).toBe(false);
  });

  it.each([
    { state: {}, canUse: true, block: null, restore: true },
    { state: { supported: null }, canUse: true, block: null, restore: true },
    { state: { available: false }, canUse: false, block: 'offline', restore: true },
    { state: { supported: false }, canUse: false, block: 'unsupported', restore: false },
    {
      state: { supported: false, available: false },
      canUse: false,
      block: 'unsupported',
      restore: false,
    },
  ])('tells whether the TV can be changed for $state', ({ state, canUse, block, restore }) => {
    const { sources, derived } = setup();

    sources.view.set(view(state));

    expect(derived.canUse()).toBe(canUse);
    expect(derived.block()).toBe(block);
    expect(derived.restoreVisible()).toBe(restore);
  });

  it.each([
    { extended: true, launcherLevel: 2, quickSleep: true, extras: true },
    { extended: false, launcherLevel: 2, quickSleep: false, extras: true },
    { extended: true, launcherLevel: 1, quickSleep: false, extras: false },
    { extended: true, launcherLevel: null, quickSleep: false, extras: false },
  ])(
    'enables newer features for level $launcherLevel, extended $extended',
    ({ extended, launcherLevel, quickSleep, extras }) => {
      const { sources, derived } = setup();

      sources.view.set(view({ extended, launcherLevel }));

      expect(derived.quickSleep()).toBe(quickSleep);
      expect(derived.launcherExtras()).toBe(extras);
    },
  );

  it('offers an update only when the installed launcher is behind', () => {
    const { sources, derived } = setup();

    sources.view.set(view({ publishedVersion: '1.1.0' }));
    expect(derived.updateAvailable()).toBe(true);

    sources.view.set(view({ publishedVersion: '1.0.0' }));
    expect(derived.updateAvailable()).toBe(false);

    sources.view.set(view({ installed: false, publishedVersion: '1.1.0' }));
    expect(derived.updateAvailable()).toBe(false);
  });

  it('hides an update that did not help until a newer one is published', () => {
    const { sources, derived } = setup();
    sources.view.set(view({ publishedVersion: '1.1.0' }));

    sources.staleUpdate.set({ published: '1.1.0' });
    expect(derived.updateAvailable()).toBe(false);

    sources.view.set(view({ publishedVersion: '1.2.0' }));
    expect(derived.updateAvailable()).toBe(true);

    sources.view.set(view({ publishedVersion: null, launcherLevel: 1 }));
    expect(derived.updateAvailable()).toBe(false);
  });

  it('groups the apps and previews them in launcher order', () => {
    const { sources, derived } = setup();
    sources.view.set(view());
    sources.draft.set(draftWith({ items: ['com.example.zulu'] }));
    sources.shortcuts.set([shortcut('com.example.alpha', { customLabel: 'Movies' })]);

    const groups = derived.groups();

    expect(packages(groups.chosen)).toEqual(['com.example.zulu']);
    expect(groups.others.map((row) => row.label)).toEqual(['Movies', 'Off']);
    expect(packages(groups.factory)).toEqual(['com.example.vendor']);
    expect(packages(derived.preview())).toEqual(['com.example.zulu', 'com.example.alpha']);
  });

  it('keeps the lists empty while there is no draft', () => {
    const { sources, derived } = setup();

    sources.view.set(view());

    expect(derived.groups()).toEqual({ chosen: [], others: [], factory: [] });
    expect(derived.preview()).toEqual([]);
    expect(derived.dirty()).toBe(false);
  });

  it('offers the remote apps only from current shortcuts and when they differ', () => {
    const { sources, derived } = setup();
    sources.view.set(view());
    sources.draft.set(draftWith());
    sources.shortcuts.set([
      shortcut('com.example.alpha'),
      shortcut('com.example.off'),
      shortcut('com.example.zulu', { enabled: false }),
    ]);

    expect(derived.controlApps()).toEqual(['com.example.alpha']);
    expect(derived.canUseControlApps()).toBe(true);

    sources.draft.set(draftWith({ items: ['com.example.alpha'] }));
    expect(derived.canUseControlApps()).toBe(false);

    sources.draft.set(null);
    expect(derived.canUseControlApps()).toBe(false);

    sources.draft.set(draftWith());
    sources.shortcutsCurrent.set(false);
    expect(derived.controlApps()).toEqual([]);
    expect(derived.canUseControlApps()).toBe(false);
  });

  it('is dirty only when the draft would change what the TV receives', () => {
    const { sources, derived } = setup();
    sources.view.set(view());

    sources.draft.set(draftWith({ items: ['com.example.missing'] }));
    expect(derived.dirty()).toBe(false);
    expect(derived.pending()).toBe(false);

    sources.draft.set(draftWith({ items: ['com.example.alpha'] }));
    expect(derived.dirty()).toBe(true);
    expect(derived.pending()).toBe(true);
  });

  it('stays pending when a saved configuration was not applied', () => {
    const { sources, derived } = setup();
    sources.view.set(view());
    sources.draft.set(DEFAULT_LIVRE_CONFIG);

    sources.unapplied.set(true);

    expect(derived.dirty()).toBe(false);
    expect(derived.pending()).toBe(true);
  });
});

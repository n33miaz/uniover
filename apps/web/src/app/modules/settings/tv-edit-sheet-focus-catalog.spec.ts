import { signal } from '@angular/core';
import { SystemApi, TvAppOption, TvFocusCatalog, TvItem } from './system-api';
import { TvEditSheetFocusCatalog } from './tv-edit-sheet-focus-catalog';

const tv = (kind: TvItem['kind']): TvItem => ({ id: 'tv-1', kind }) as TvItem;

function setup(tvFocusCatalog: () => Promise<TvFocusCatalog>) {
  const read = vi.fn(tvFocusCatalog);
  const apps = signal<readonly TvAppOption[]>([
    { package: 'app.zebra', label: 'Zebra' },
    { package: 'app.alfa', label: 'Alfa' },
  ] as TvAppOption[]);
  const catalog = new TvEditSheetFocusCatalog(
    { tvFocusCatalog: read } as unknown as SystemApi,
    apps,
  );
  return { catalog, read };
}

const saved: TvFocusCatalog = {
  packages: ['app.zebra', 'com.netflix.ninja', 'app.unknown'],
  defaults: ['com.netflix.ninja'],
  isCustom: true,
};

describe('TvEditSheetFocusCatalog', () => {
  it('lists the chosen apps first and names the ones that are not installed', async () => {
    const { catalog, read } = setup(async () => saved);
    expect(catalog.rows()).toEqual([]);

    await catalog.load(tv('android'));

    expect(read).toHaveBeenCalledWith('tv-1');
    expect(catalog.rows()).toEqual([
      { package: 'app.unknown', label: 'app.unknown', on: true },
      { package: 'com.netflix.ninja', label: 'Netflix', on: true },
      { package: 'app.zebra', label: 'Zebra', on: true },
      { package: 'app.alfa', label: 'Alfa', on: false },
    ]);
  });

  it('is changed only while the choice differs from the saved one', async () => {
    const { catalog } = setup(async () => saved);
    expect(catalog.changed()).toBe(false);
    await catalog.load(tv('android'));
    expect(catalog.changed()).toBe(false);

    catalog.toggle('app.alfa', true);
    catalog.toggle('app.alfa', true);
    expect(catalog.chosen()).toEqual([...saved.packages, 'app.alfa']);
    expect(catalog.changed()).toBe(true);

    catalog.toggle('app.alfa', false);
    expect(catalog.changed()).toBe(false);
  });

  it('restores the factory list', async () => {
    const { catalog } = setup(async () => saved);
    catalog.restore();
    expect(catalog.chosen()).toEqual([]);

    await catalog.load(tv('android'));
    catalog.restore();
    expect(catalog.chosen()).toEqual(saved.defaults);
    expect(catalog.changed()).toBe(true);
  });

  it.each([null, tv('samsung'), tv('roku')])('does not read the catalog of %o', async (item) => {
    const { catalog, read } = setup(async () => saved);
    await catalog.load(item);
    expect(read).not.toHaveBeenCalled();
    expect(catalog.rows()).toEqual([]);
  });

  it('keeps the list hidden when the catalog cannot be read', async () => {
    const { catalog } = setup(() => Promise.reject(new Error('offline')));
    await catalog.load(tv('android'));
    expect(catalog.rows()).toEqual([]);
    expect(catalog.changed()).toBe(false);
  });
});

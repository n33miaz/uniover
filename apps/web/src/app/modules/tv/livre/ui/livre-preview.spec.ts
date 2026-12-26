import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { ClockService } from '../../../../core/time/clock.service';
import { LivreAppRow, PREVIEW_MAX_TILES, previewClock } from '../data/livre-config';
import { DEFAULT_LIVRE_CONFIG, LivreConfig } from '../data/livre-types';
import { LivrePreview } from './livre-preview';

const PHOTO = 'data:image/png;base64,AAAA';
const NOW = new Date(2026, 9, 31, 21, 5, 9);

type Changes = { [K in keyof LivreConfig]?: Partial<LivreConfig[K]> };

function configWith(changes: Changes = {}): LivreConfig {
  const base = DEFAULT_LIVRE_CONFIG;
  return {
    clock: { ...base.clock, ...changes.clock },
    wallpaper: { ...base.wallpaper, ...changes.wallpaper },
    apps: { ...base.apps, ...changes.apps },
    icons: { ...base.icons, ...changes.icons },
    builtin: { ...base.builtin, ...changes.builtin },
    sleep: { ...base.sleep, ...changes.sleep },
  };
}

function rows(count: number): LivreAppRow[] {
  return Array.from({ length: count }, (_, index) => ({
    package: `com.exemplo.app${index}`,
    label: `App ${index}`,
    factory: false,
    disabled: false,
    chosen: false,
    subject: {
      package: `com.exemplo.app${index}`,
      position: index,
      customLabel: null,
      tvLabel: `App ${index}`,
    },
  }));
}

describe('LivrePreview', () => {
  let fixture: ComponentFixture<LivrePreview>;
  let now: WritableSignal<Date>;

  async function mount(
    config: LivreConfig = configWith(),
    apps: readonly LivreAppRow[] = rows(2),
    photoUrl?: string | null,
  ): Promise<void> {
    now = signal(NOW);
    TestBed.configureTestingModule({
      providers: [{ provide: ClockService, useValue: { now } }],
    });
    fixture = TestBed.createComponent(LivrePreview);
    fixture.componentRef.setInput('config', config);
    fixture.componentRef.setInput('apps', apps);
    if (photoUrl !== undefined) fixture.componentRef.setInput('photoUrl', photoUrl);
    await fixture.whenStable();
  }

  async function update(name: 'config' | 'apps' | 'photoUrl', value: unknown): Promise<void> {
    fixture.componentRef.setInput(name, value);
    await fixture.whenStable();
  }

  const root = () => fixture.nativeElement as HTMLElement;
  const find = (selector: string) => root().querySelector<HTMLElement>(selector);
  const all = (selector: string) => Array.from(root().querySelectorAll<HTMLElement>(selector));
  const names = () => all('.name').map((name) => name.textContent);

  it('is a single labelled image for the screen reader', async () => {
    await mount();

    const images = all('[role="img"]');
    expect(images).toHaveLength(1);
    expect(images[0]?.getAttribute('aria-label')).toBe('Pré-visualização da Home da TV');
  });

  describe('wallpaper', () => {
    it('draws the gradient with the configured colors, without photo or dimming', async () => {
      await mount(configWith({ wallpaper: { colors: ['#ff0000', '#00ff00'] } }));

      const background = find('.stage')?.style.background;
      expect(background).toContain('linear-gradient');
      expect(background).toContain('rgb(255, 0, 0)');
      expect(background).toContain('rgb(0, 255, 0)');
      expect(find('.photo')).toBeNull();
      expect(find('.dim')).toBeNull();
    });

    it('draws the photo, decorative and not draggable, under the configured dimming', async () => {
      await mount(configWith({ wallpaper: { type: 'photo', dim: 0.6 } }), rows(1), PHOTO);

      const photo = find('img.photo');
      expect(photo?.getAttribute('src')).toBe(PHOTO);
      expect(photo?.getAttribute('alt')).toBe('');
      expect(photo?.getAttribute('draggable')).toBe('false');
      expect(find('.dim')?.style.opacity).toBe('0.6');
    });

    it('falls back to the gradient when the photo wallpaper has no photo yet', async () => {
      await mount(configWith({ wallpaper: { type: 'photo' } }));

      expect(find('.photo')).toBeNull();
      expect(find('.dim')).toBeNull();
      expect(find('.stage')?.style.background).toContain('linear-gradient');

      await update('photoUrl', PHOTO);

      expect(find('img.photo')?.getAttribute('src')).toBe(PHOTO);
    });

    it('ignores a photo while the wallpaper is a gradient', async () => {
      await mount(configWith(), rows(1), PHOTO);

      expect(find('.photo')).toBeNull();
      expect(find('.dim')).toBeNull();
    });
  });

  describe('clock', () => {
    it('shows the time and the date, and follows the clock service', async () => {
      await mount();
      const { clock } = configWith();

      expect(find('.time')?.textContent).toBe('21:05');
      expect(find('.date')?.textContent).toBe('sábado, 31 de outubro');

      now.set(new Date(2026, 10, 1, 8, 30));
      await fixture.whenStable();

      expect(find('.time')?.textContent).toBe('08:30');
      expect(find('.date')?.textContent).toBe(previewClock(now(), clock).date);
    });

    it('applies the seconds and the 12 hour format', async () => {
      await mount(configWith({ clock: { seconds: true } }));
      expect(find('.time')?.textContent).toBe('21:05:09');

      const config = configWith({ clock: { format: '12h' } });
      await update('config', config);
      expect(find('.time')?.textContent).toBe(previewClock(NOW, config.clock).time);
      expect(find('.time')?.textContent).toContain('09:05');
    });

    it('leaves out only the date when the date is off', async () => {
      await mount(configWith({ clock: { date: false } }));

      expect(find('.time')).not.toBeNull();
      expect(find('.date')).toBeNull();
    });

    it('keeps the date when only the clock is off, as the TV does', async () => {
      await mount(configWith({ clock: { enabled: false, date: true } }));

      expect(find('.time')).toBeNull();
      expect(find('.date')).not.toBeNull();
      expect(all('app-tv-app-icon')).toHaveLength(2);
    });

    it('leaves out the time and the date when both are off', async () => {
      await mount(configWith({ clock: { enabled: false, date: false } }));

      expect(find('.clock')).toBeNull();
      expect(all('app-tv-app-icon')).toHaveLength(2);
    });
  });

  it('marks the stage with the clock and icon sizes, and updates them', async () => {
    await mount();
    expect(Array.from(find('.stage')?.classList ?? [])).toEqual(
      expect.arrayContaining(['stage', 'clock-large', 'icon-medium']),
    );

    await update('config', configWith({ clock: { size: 'small' }, icons: { size: 'large' } }));

    const classes = Array.from(find('.stage')?.classList ?? []);
    expect(classes).toEqual(expect.arrayContaining(['stage', 'clock-small', 'icon-large']));
    expect(classes).not.toContain('clock-large');
    expect(classes).not.toContain('icon-medium');
  });

  describe('row of apps', () => {
    it('draws one icon and name per app, in the given order', async () => {
      await mount(configWith(), rows(3));

      expect(all('app-tv-app-icon')).toHaveLength(3);
      expect(names()).toEqual(['App 0', 'App 1', 'App 2']);

      await update('apps', rows(3).reverse());

      expect(names()).toEqual(['App 2', 'App 1', 'App 0']);
    });

    it.each(['focus', 'never'] as const)('draws no names when labels are "%s"', async (labels) => {
      await mount(configWith({ icons: { labels } }));

      expect(all('app-tv-app-icon')).toHaveLength(2);
      expect(names()).toEqual([]);
    });

    it.each([
      { sleep: true, settings: true, reserved: 2 },
      { sleep: true, settings: false, reserved: 1 },
      { sleep: false, settings: true, reserved: 1 },
      { sleep: false, settings: false, reserved: 0 },
    ])(
      'keeps room for the built-in circles (sleep $sleep, settings $settings)',
      async ({ sleep, settings, reserved }) => {
        await mount(configWith({ builtin: { sleep, settings } }), rows(PREVIEW_MAX_TILES + 3));

        expect(all('app-tv-app-icon')).toHaveLength(PREVIEW_MAX_TILES - reserved);
        expect(all('.tile')).toHaveLength(PREVIEW_MAX_TILES);
        expect(all('.tile.sleep')).toHaveLength(sleep ? 1 : 0);
        expect(all('.tile.settings')).toHaveLength(settings ? 1 : 0);
      },
    );

    it('puts sleep and then settings after the apps', async () => {
      await mount(configWith(), rows(1));

      const tiles = all('.row > .tile').map((tile) => tile.className);
      expect(tiles).toHaveLength(3);
      expect(tiles[1]).toContain('sleep');
      expect(tiles[2]).toContain('settings');
      expect(all('.tile.sleep app-tv-icon, .tile.settings app-tv-icon')).toHaveLength(2);
    });

    it('keeps only the built-in circles when there are no apps', async () => {
      await mount(configWith(), []);

      expect(all('app-tv-app-icon')).toHaveLength(0);
      expect(all('.tile')).toHaveLength(2);
    });
  });

  describe('network, inputs and system name', () => {
    const extraTiles = () =>
      all('.row > .tile').map((tile) => tile.className.replace('tile', '').trim());

    async function mountWithExtras(
      config: LivreConfig = configWith(),
      apps: readonly LivreAppRow[] = rows(1),
    ): Promise<void> {
      await mount(config, apps);
      fixture.componentRef.setInput('extras', true);
      await fixture.whenStable();
    }

    it('draws them as the TV home does when the screen offers the switches', async () => {
      await mountWithExtras();

      expect(extraTiles().slice(1)).toEqual(['sleep', 'network', 'inputs', 'settings']);
      expect(find('.brand')?.textContent?.trim()).toBe('UniOver');
    });

    it('follows each switch', async () => {
      await mountWithExtras(configWith({ builtin: { network: false, brand: false } }));

      expect(find('.tile.network')).toBeNull();
      expect(find('.tile.inputs')).not.toBeNull();
      expect(find('.brand')).toBeNull();
    });

    it('leaves them out when the screen does not offer the switches', async () => {
      await mount();

      expect(find('.tile.network')).toBeNull();
      expect(find('.tile.inputs')).toBeNull();
      expect(find('.brand')).toBeNull();
    });

    it('keeps room for the network and inputs circles in the tile limit', async () => {
      await mountWithExtras(configWith(), rows(PREVIEW_MAX_TILES + 3));

      expect(all('app-tv-app-icon')).toHaveLength(PREVIEW_MAX_TILES - 4);
      expect(all('.tile')).toHaveLength(PREVIEW_MAX_TILES);
    });
  });
});

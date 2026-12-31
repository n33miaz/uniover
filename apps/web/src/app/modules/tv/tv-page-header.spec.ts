import { signal } from '@angular/core';
import { TvAccess } from './data/tv-access';
import { TvPrefs } from './data/tv-prefs';
import { TvStore } from './data/tv-store';
import { TvPageHeader } from './tv-page-header';

function createHeader() {
  const powerSchedule = signal<{ status: string } | null>(null);
  const selectedTv = signal<{ kind: string } | null>(null);
  const multiple = signal(false);
  const title = signal('Sala');
  const view = signal(true);
  const control = signal(true);
  const power = signal(true);
  const hasMenu = signal(false);
  const noPcEver = signal(false);
  const header = new TvPageHeader({
    store: { powerSchedule, selectedTv, multiple } as unknown as TvStore,
    prefs: { title } as unknown as TvPrefs,
    access: { view, control, power } as unknown as TvAccess,
    hasMenu,
    noPcEver,
  });
  return {
    header,
    powerSchedule,
    selectedTv,
    multiple,
    title,
    view,
    control,
    power,
    hasMenu,
    noPcEver,
  };
}

describe('TvPageHeader', () => {
  describe('scheduled', () => {
    it('is false without a schedule', () => {
      expect(createHeader().header.scheduled()).toBe(false);
    });

    for (const [status, expected] of [
      ['pending', true],
      ['dispatching', true],
      ['done', false],
      ['cancelled', false],
      ['failed', false],
    ] as const) {
      it(`is ${expected} for a ${status} schedule`, () => {
        const { header, powerSchedule } = createHeader();
        powerSchedule.set({ status });

        expect(header.scheduled()).toBe(expected);
      });
    }
  });

  describe('sleepOnly', () => {
    it('is true for a control-only user on a TV that can sleep', () => {
      const { header, power, selectedTv } = createHeader();
      power.set(false);
      selectedTv.set({ kind: 'androidtv' });

      expect(header.sleepOnly()).toBe(true);
    });

    for (const kind of ['samsung', 'roku']) {
      it(`is false for a control-only user on a ${kind} TV`, () => {
        const { header, power, selectedTv } = createHeader();
        power.set(false);
        selectedTv.set({ kind });

        expect(header.sleepOnly()).toBe(false);
      });
    }

    it('is false for a user who can power off', () => {
      const { header, selectedTv } = createHeader();
      selectedTv.set({ kind: 'androidtv' });

      expect(header.sleepOnly()).toBe(false);
    });

    it('is false for a user who cannot control the TV', () => {
      const { header, control, power, selectedTv } = createHeader();
      control.set(false);
      power.set(false);
      selectedTv.set({ kind: 'androidtv' });

      expect(header.sleepOnly()).toBe(false);
    });
  });

  describe('powerLabel', () => {
    it('offers to power off the TV', () => {
      expect(createHeader().header.powerLabel()).toBe('Desligar a TV');
    });

    it('mentions a scheduled power-off', () => {
      const { header, powerSchedule } = createHeader();
      powerSchedule.set({ status: 'pending' });

      expect(header.powerLabel()).toBe('Desligar a TV, há desligamento agendado');
    });

    it('offers only to turn the screen off without power permission, even with a schedule', () => {
      const { header, power, powerSchedule } = createHeader();
      power.set(false);
      powerSchedule.set({ status: 'pending' });

      expect(header.powerLabel()).toBe('Apagar a tela da TV');
    });
  });

  describe('sideCount', () => {
    for (const { hasMenu, view, power, expected } of [
      { hasMenu: false, view: false, power: false, expected: 1 },
      { hasMenu: false, view: true, power: false, expected: 1 },
      { hasMenu: false, view: false, power: true, expected: 1 },
      { hasMenu: true, view: false, power: false, expected: 2 },
      { hasMenu: false, view: true, power: true, expected: 2 },
      { hasMenu: true, view: true, power: true, expected: 2 },
    ]) {
      it(`is ${expected} with hasMenu=${hasMenu}, view=${view}, power=${power}`, () => {
        const fixture = createHeader();
        fixture.hasMenu.set(hasMenu);
        fixture.view.set(view);
        fixture.power.set(power);

        expect(fixture.header.sideCount()).toBe(expected);
      });
    }
  });

  describe('titleSize', () => {
    for (const [letters, size] of [
      [0, 'short'],
      [6, 'short'],
      [7, 'medium'],
      [12, 'medium'],
      [13, 'long'],
    ] as const) {
      it(`is ${size} for ${letters} letters`, () => {
        const { header, title } = createHeader();
        title.set('a'.repeat(letters));

        expect(header.titleSize()).toBe(size);
      });
    }
  });

  describe('titleLabel', () => {
    it('offers to customize a single TV', () => {
      expect(createHeader().header.titleLabel()).toBe('Sala, personalizar');
    });

    it('offers to switch between several TVs', () => {
      const { header, multiple } = createHeader();
      multiple.set(true);

      expect(header.titleLabel()).toBe('Sala, trocar de TV');
    });

    it('follows the current title', () => {
      const { header, title } = createHeader();
      header.titleLabel();
      title.set('Quarto');

      expect(header.titleLabel()).toBe('Quarto, personalizar');
    });
  });

  describe('titleAction', () => {
    it('switches between several TVs even without control or a PC', () => {
      const { header, multiple, control, noPcEver } = createHeader();
      multiple.set(true);
      control.set(false);
      noPcEver.set(true);

      expect(header.titleAction()).toBe('switch');
    });

    it('customizes a single TV for a user who controls it', () => {
      expect(createHeader().header.titleAction()).toBe('customize');
    });

    it('does nothing on a single TV without control', () => {
      const { header, control } = createHeader();
      control.set(false);

      expect(header.titleAction()).toBeNull();
    });

    it('does nothing on a single TV before any PC was added', () => {
      const { header, noPcEver } = createHeader();
      noPcEver.set(true);

      expect(header.titleAction()).toBeNull();
    });
  });
});

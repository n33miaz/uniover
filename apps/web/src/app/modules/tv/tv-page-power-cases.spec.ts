import { TestBed } from '@angular/core/testing';
import { TvPrefs } from './data/tv-prefs';
import { TvSelection } from './data/tv-selection';
import { TvPage } from './tv-page';
import { mountTvPage, resetTvPage, tvPageActions } from './tv-page-group-cases-kit';
import { FakeTvStore, makeTv } from './tv-test-kit';

describe('TvPage', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const { render, byLabel, customizeSheet } =
    tvPageActions(() => ({ fixture, root }));
  const titleButton = () => root.querySelector<HTMLButtonElement>('h1 button')!;

  beforeEach(async () => {
    ({ store, fixture, root } = await mountTvPage());
  });

  afterEach(resetTvPage);
  describe('power', () => {
    const sheetButton = (name: string) =>
      [...root.querySelectorAll<HTMLButtonElement>('app-power-sheet button')].find(
        (b) => b.textContent?.trim() === name,
      )!;

    it('opens the sheet and only asks after the confirmation', async () => {
      expect(root.querySelector('app-power-sheet')).toBeNull();
      byLabel('Desligar a TV').click();
      await render();
      expect(root.querySelector('app-power-sheet')).not.toBeNull();
      expect(root.querySelector('app-power-sheet dialog')?.getAttribute('aria-label')).toBe(
        'Desligar a TV',
      );
      expect(store.powerOff).not.toHaveBeenCalled();

      sheetButton('Desligar').click();
      await render();
      expect(store.powerOff).toHaveBeenCalledTimes(1);
      expect(root.querySelector('app-power-sheet')).toBeNull();
    });

    it('is green, enabled and named "Ligar a TV" with the TV off, and only opens the sheet', async () => {
      const key = root.querySelector<HTMLButtonElement>('.head .power')!;
      expect(key.classList).not.toContain('turn-on');
      store.status.set('tv-off');
      // The phone controls the TV and its PC is off: no other key has a way out.
      store.canSend.set(false);
      await render();
      expect(key.classList).toContain('turn-on');
      expect(key.getAttribute('aria-label')).toBe('Ligar a TV');
      expect(key.disabled).toBe(false);

      store.wake.mockClear();
      key.click();
      await render();
      expect(root.querySelector('app-power-sheet dialog')?.getAttribute('aria-label')).toBe(
        'Ligar a TV',
      );
      expect(store.wake).not.toHaveBeenCalled();
      expect(store.powerOff).not.toHaveBeenCalled();
      expect(store.sendKey).not.toHaveBeenCalled();

      sheetButton('Ligar').click();
      await vi.waitFor(() => expect(store.wake).toHaveBeenCalledOnce());
      expect(store.powerOff).not.toHaveBeenCalled();
    });

    it('stays disabled with the PC off', async () => {
      store.status.set('pc-off');
      store.pcOff.set(true);
      store.canSend.set(false);
      await render();
      const key = byLabel('Desligar a TV');
      expect(key.disabled).toBe(true);
      expect(key.classList).not.toContain('turn-on');
    });

    it('Esc closes the modal and sends nothing', async () => {
      byLabel('Desligar a TV').click();
      await render();
      root
        .querySelector('app-power-sheet dialog')!
        .dispatchEvent(new Event('cancel', { cancelable: true }));
      await render();
      expect(root.querySelector('app-power-sheet')).toBeNull();
      expect(store.powerOff).not.toHaveBeenCalled();
    });
  });

  describe('several TVs', () => {
    const CASA = makeTv('casa', { name: 'Casa', isDefault: true });
    const AMIGO = makeTv('amigo', { name: 'Raphael', kind: 'samsung' });
    const showTvs = async (list = [CASA, AMIGO]) => {
      store.tvs.set(list);
      const selection = TestBed.inject(TvSelection);
      selection.setTvs(list);
      // O store de mentira troca a TV dele; a escolha de verdade (nome, preferências) é a do TvSelection.
      store.selectTv.mockImplementation((id) => selection.select(id));
      await render();
    };
    const switchSheet = () => root.querySelector<HTMLElement>('app-tv-switcher');
    const rows = () => [
      ...root.querySelectorAll<HTMLButtonElement>('app-tv-switcher button.ui-row'),
    ];

    afterEach(() => localStorage.clear());

    it('with a single TV the name is exactly what it always was: no arrow, and it opens Personalizar', async () => {
      await showTvs([CASA]);
      expect(root.querySelector('h1 .chevron')).toBeNull();
      expect(titleButton().getAttribute('aria-label')).toBe('TV, personalizar');
      titleButton().click();
      await render();
      expect(customizeSheet()).not.toBeNull();
      expect(switchSheet()).toBeNull();
    });

    it('with two TVs the name becomes the selector: the name of the TV, a discreet arrow and a name that says what it does', async () => {
      await showTvs();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Casa');
      expect(titleButton().classList.contains('switcher')).toBe(true);
      expect(titleButton().querySelector('.chevron')).not.toBeNull();
      expect(titleButton().getAttribute('aria-label')).toBe('Casa, trocar de TV');
      expect(titleButton().getAttribute('aria-haspopup')).toBe('dialog');
    });

    it('opens a sheet that lists the TVs, with the one in use marked, and leaves Personalizar to the menu', async () => {
      await showTvs();
      titleButton().click();
      await render();
      expect(customizeSheet()).toBeNull();
      expect(switchSheet()).not.toBeNull();
      expect(root.querySelector('app-tv-panel h2')?.textContent?.trim()).toBe('Escolher a TV');
      expect(rows().map((row) => row.querySelector('.ui-row-title')?.textContent?.trim())).toEqual([
        'Casa',
        'Raphael',
      ]);
      expect(rows().map((row) => row.getAttribute('aria-current'))).toEqual(['true', null]);
    });

    it('switches to the TV that was touched and closes the sheet', async () => {
      await showTvs();
      titleButton().click();
      await render();
      rows()[1].click();
      await render();
      expect(store.selectTv).toHaveBeenCalledWith('amigo');
      expect(switchSheet()).toBeNull();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Raphael');
    });

    it('gives the name back to the person: a nickname wins over the name of the TV', async () => {
      await showTvs();
      TestBed.inject(TvPrefs).set({ name: 'Sala' });
      await render();
      expect(root.querySelector('h1')?.textContent?.trim()).toBe('Sala');
      expect(titleButton().getAttribute('aria-label')).toBe('Sala, trocar de TV');
    });

    it('closes the sheet if the account stops having more than one TV', async () => {
      await showTvs();
      titleButton().click();
      await render();
      expect(switchSheet()).not.toBeNull();
      await showTvs([CASA]);
      expect(switchSheet()).toBeNull();
      expect(root.querySelector('h1 .chevron')).toBeNull();
    });
  });
});

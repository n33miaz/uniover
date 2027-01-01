import { TestBed } from '@angular/core/testing';
import { TvPrefs } from '../data/tv-prefs';
import { ControlPage } from './control.page';
import {
  byControlLabel,
  currentControlPage,
  enableControlPages,
  renderControlPage,
  setupControlPage,
  type ControlPageFixture,
} from './control.page-spec-kit';

describe('ControlPage personalization', () => {
  let store: ReturnType<typeof setupControlPage>['store'];
  let fixture: ControlPageFixture;
  let root: HTMLElement;

  const render = () => renderControlPage(fixture);
  const byLabel = (label: string, scope: ParentNode = root) => byControlLabel(root, label, scope);
  const panels = (host: ParentNode = root) => host.querySelectorAll<HTMLElement>('.panel');
  const current = (host: ParentNode = root) => currentControlPage(root, host);

  beforeEach(() => {
    const setup = setupControlPage();
    store = setup.store;
    fixture = setup.fixture;
    root = setup.root;
  });

  afterEach(() => localStorage.clear());

  describe('what Personalizar chooses', () => {
    const prefs = () => TestBed.inject(TvPrefs);
    const remote = () => root.querySelector<HTMLElement>('.remote')!;
    const roundLabels = () =>
      [...root.querySelectorAll('.round-grid .round')].map((el) => el.getAttribute('aria-label'));

    it('gives the bottom keys the comfortable scale by default, and follows the size at once', () => {
      expect(remote().style.getPropertyValue('--key-scale')).toBe('1');
      prefs().set({ buttonSize: 'compact' });
      render();
      expect(remote().style.getPropertyValue('--key-scale')).toBe('0.9');
      prefs().set({ buttonSize: 'large' });
      render();
      expect(remote().style.getPropertyValue('--key-scale')).toBe('1.15');
    });

    it('lays the round keys out in three columns whatever the size or the media keys', () => {
      const cols = () => root.querySelector('.round-grid')!.getAttribute('data-cols');
      expect(cols()).toBe('3');
      prefs().set({ buttonSize: 'large' });
      render();
      expect(cols()).toBe('3');
      prefs().set({ showMedia: false });
      render();
      expect(cols()).toBe('3');
      prefs().set({ buttonSize: 'compact' });
      render();
      expect(cols()).toBe('3');
    });

    it('counts the rows of round keys, which the alignment with the pills depends on', () => {
      const rows = () => root.querySelector('.round-grid')!.getAttribute('data-rows');
      expect(rows()).toBe('2');
      prefs().set({ buttonSize: 'large' });
      render();
      expect(rows()).toBe('2');
      prefs().set({ buttonSize: 'comfortable', showMedia: false });
      render();
      expect(rows()).toBeNull();
    });

    it('hides the three media keys, keeping back, home and gear, and brings them back', () => {
      prefs().set({ showMedia: false });
      render();
      expect(roundLabels()).toEqual(['Voltar', 'Início da TV', 'Configurações da TV']);
      for (const label of ['Anterior', 'Pausar', 'Próxima']) {
        expect(byLabel(label)).toBeNull();
      }
      expect(byLabel('Mudo')).not.toBeNull();

      prefs().set({ showMedia: true });
      render();
      expect(roundLabels()).toHaveLength(6);
    });

    it('hides the channel pill, and the volume pill stays', () => {
      prefs().set({ showChannel: false });
      render();
      expect(root.querySelectorAll('.pill')).toHaveLength(1);
      expect(root.querySelector('.pill.volume')).not.toBeNull();
      expect(root.querySelector('[aria-label="Canal"]')).toBeNull();
      expect(byLabel('Próximo canal')).toBeNull();
      expect(root.querySelector('.bottom')!.classList.contains('no-channel')).toBe(true);

      prefs().set({ showChannel: true });
      render();
      expect(root.querySelectorAll('.pill')).toHaveLength(2);
      expect(root.querySelector('.bottom')!.classList.contains('no-channel')).toBe(false);
    });

    describe('layout of the volume and channel pills', () => {
      const bottom = () => root.querySelector<HTMLElement>('.bottom')!;
      const bottomOrder = () =>
        [...bottom().children].map((el) =>
          el.matches('.round-grid')
            ? 'round'
            : el.matches('.aux-row')
              ? 'aux'
              : (el.getAttribute('aria-label') ?? el.tagName),
        );
      const pillLabels = (name: string) =>
        [...root.querySelectorAll(`[aria-label="${name}"] > :not(.hl)`)].map((el) =>
          el.matches('.level') ? 'level' : el.getAttribute('aria-label'),
        );

      it('has the pills on the sides by default: volume, round keys and channel, in that order', () => {
        expect(bottom().getAttribute('data-pills')).toBe('sides');
        expect(bottomOrder()).toEqual(['aux', 'Volume', 'round', 'Canal']);
        expect(pillLabels('Volume')).toEqual(['Aumentar o volume', 'level', 'Diminuir o volume']);
        expect(pillLabels('Canal')).toEqual(['Próximo canal', 'level', 'Canal anterior']);
      });

      it('puts the two pills in a row above the round keys, in the document too, so Tab follows the screen', () => {
        prefs().set({ pillLayout: 'row' });
        render();
        expect(bottom().getAttribute('data-pills')).toBe('row');
        expect(bottomOrder()).toEqual(['aux', 'Volume', 'Canal', 'round']);
        expect(pillLabels('Volume')).toEqual(['Diminuir o volume', 'level', 'Aumentar o volume']);
        expect(pillLabels('Canal')).toEqual(['Canal anterior', 'level', 'Próximo canal']);
      });

      it('has the same buttons, with the same accessible names, in both layouts', () => {
        const names = () =>
          [...bottom().querySelectorAll('button')]
            .map((el) => el.getAttribute('aria-label'))
            .sort();
        const before = names();
        expect(before).toHaveLength(12);
        prefs().set({ pillLayout: 'row' });
        render();
        expect(names()).toEqual(before);
        prefs().set({ pillLayout: 'sides' });
        render();
        expect(names()).toEqual(before);
      });

      it.each(['sides', 'row'] as const)(
        'still sends the volume and channel keys with the pills in "%s"',
        async (pillLayout) => {
          prefs().set({ pillLayout });
          render();
          for (const [label, key] of [
            ['Aumentar o volume', 'VOLUME_UP'],
            ['Diminuir o volume', 'VOLUME_DOWN'],
            ['Próximo canal', 'CHANNEL_UP'],
            ['Canal anterior', 'CHANNEL_DOWN'],
          ]) {
            store.sendKey.mockClear();
            byLabel(label).click();
            await fixture.whenStable();
            expect(store.sendKey, label).toHaveBeenCalledWith(key);
          }
        },
      );

      it('keeps the volume level, spoken and shown, in the row layout too', () => {
        prefs().set({ pillLayout: 'row' });
        render();
        const level = root.querySelector('.pill.volume .level[role="img"]')!;
        expect(level.getAttribute('aria-label')).toBe('Volume 22');
        expect(level.textContent).toContain('22');
        expect(
          root.querySelector<HTMLElement>('.pill.volume')!.style.getPropertyValue('--level'),
        ).toBe('0.22');
      });

      it('keeps the round keys in three columns in the row layout too, whatever the size or the media keys', () => {
        prefs().set({ pillLayout: 'row' });
        const cols = () => root.querySelector('.round-grid')!.getAttribute('data-cols');
        render();
        expect(cols()).toBe('3');
        prefs().set({ buttonSize: 'large' });
        render();
        expect(cols()).toBe('3');
        prefs().set({ showMedia: false });
        render();
        expect(cols()).toBe('3');
        expect(roundLabels()).toEqual(['Voltar', 'Início da TV', 'Configurações da TV']);
      });

      it('with the channel hidden the volume pill stays alone above the round keys, in the row layout', () => {
        prefs().set({ pillLayout: 'row', showChannel: false });
        render();
        expect(bottomOrder()).toEqual(['aux', 'Volume', 'round']);
        expect(root.querySelectorAll('.pill')).toHaveLength(1);
        expect(bottom().classList.contains('no-channel')).toBe(true);
        expect(byLabel('Próximo canal')).toBeNull();
        prefs().set({ showChannel: true });
        render();
        expect(bottomOrder()).toEqual(['aux', 'Volume', 'Canal', 'round']);
      });

      it('switches back to the sides at once, with the same elements and no leftovers', () => {
        prefs().set({ pillLayout: 'row' });
        render();
        prefs().set({ pillLayout: 'sides' });
        render();
        expect(bottom().getAttribute('data-pills')).toBe('sides');
        expect(bottomOrder()).toEqual(['aux', 'Volume', 'round', 'Canal']);
        expect(root.querySelectorAll('.pill')).toHaveLength(2);
        expect(root.querySelectorAll('.round-grid .round')).toHaveLength(6);
      });
    });

    it('keeps the ring and the pages turned on whatever else is hidden', () => {
      prefs().set({
        showMedia: false,
        showChannel: false,
        buttonSize: 'large',
        showNumbers: true,
        showTouchpad: true,
      });
      render();
      expect(panels()).toHaveLength(3);
      expect(root.querySelector('app-page-dots, .dot')).toBeNull();
      expect(root.querySelector('.ok')).not.toBeNull();
    });

    describe('page the stage opens on', () => {
      const reopen = () => {
        const again = TestBed.createComponent(ControlPage);
        again.detectChanges();
        return again.nativeElement as HTMLElement;
      };

      beforeEach(() => enableControlPages(fixture));

      it.each([
        ['directions', [true, false, false]],
        ['numbers', [false, true, false]],
        ['touchpad', [false, false, true]],
      ] as const)('"%s" opens on that page, whatever the tab remembers', (startPage, expected) => {
        sessionStorage.setItem('uniover.tv.stage-page', 'touchpad');
        prefs().set({ startPage });
        expect(current(reopen())).toEqual(expected.map((on) => (on ? 'true' : null)));
      });

      it('"last" opens on the page the tab remembers, and on the first one when it remembers none', () => {
        prefs().set({ startPage: 'last' });
        sessionStorage.removeItem('uniover.tv.stage-page');
        expect(current(reopen())).toEqual(['true', null, null]);
        sessionStorage.setItem('uniover.tv.stage-page', 'numbers');
        expect(current(reopen())).toEqual([null, 'true', null]);
      });

      it('is the last used page by default, as the control always did', () => {
        sessionStorage.setItem('uniover.tv.stage-page', 'touchpad');
        expect(current(reopen())).toEqual([null, null, 'true']);
      });

      it('opens on the directions when the chosen page is turned off', () => {
        prefs().set({ startPage: 'numbers', showNumbers: false });
        const host = reopen();
        expect(panels(host)).toHaveLength(2);
        expect(current(host)).toEqual(['true', null]);
      });
    });
  });
});

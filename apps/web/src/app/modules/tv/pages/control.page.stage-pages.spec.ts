import { TestBed } from '@angular/core/testing';
import { TvPrefs } from '../data/tv-prefs';
import { FakeTvStore } from '../tv-test-kit';
import { ControlPage } from './control.page';
import {
  byControlLabel,
  enableControlPages,
  renderControlPage,
  setupControlPage,
} from './control.page-spec-kit';

describe('ControlPage', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<ControlPage>>;
  let root: HTMLElement;
  let scrollTo: ReturnType<typeof vi.fn>;

  const render = () => renderControlPage(fixture);
  const byLabel = (label: string, scope: ParentNode = root) => byControlLabel(root, label, scope);
  const panels = (host: ParentNode = root) => host.querySelectorAll<HTMLElement>('.panel');
  /** A página à vista: a única que não está inerte. */
  const current = (host: ParentNode = root) =>
    [...panels(host)].map((panel) => (panel.hasAttribute('inert') ? null : 'true'));
  /** Liga em Personalizar as duas páginas opcionais do palco (números e touchpad). */
  const enablePages = () => enableControlPages(fixture);

  beforeEach(() => {
    const setup = setupControlPage();
    store = setup.store;
    fixture = setup.fixture;
    root = setup.root;
    scrollTo = setup.scrollTo;
  });

  describe('the pages of the central block by default', () => {
    it('is only the directions with OK: the numbers and the touchpad are opt-in, so nothing slides', () => {
      expect(panels()).toHaveLength(1);
      expect(panels()[0].querySelector('app-directional-ring .ok')).not.toBeNull();
      expect(root.querySelector('app-number-pad, app-touchpad-surface')).toBeNull();
      const pager = root.querySelector('.pager')!;
      expect(pager.getAttribute('data-pages')).toBe('1');
      expect(pager.hasAttribute('tabindex')).toBe(false);
      expect(panels()[0].hasAttribute('aria-label')).toBe(false);
    });

    it('adds only the page the person turns on, in its place', () => {
      TestBed.inject(TvPrefs).set({ showTouchpad: true });
      render();
      expect([...panels()].map((el) => el.getAttribute('data-page'))).toEqual([
        'directions',
        'touchpad',
      ]);
      TestBed.inject(TvPrefs).set({ showNumbers: true, showTouchpad: false });
      render();
      expect([...panels()].map((el) => el.getAttribute('data-page'))).toEqual([
        'directions',
        'numbers',
      ]);
    });
  });

  describe('the three pages of the central block, all turned on', () => {
    beforeEach(enablePages);

    it('are the directions with OK, the numbers and, last, the touchpad, in that order', () => {
      expect(panels()).toHaveLength(3);
      expect(panels()[0].querySelector('app-directional-ring')).not.toBeNull();
      expect(panels()[0].querySelector('.ok')?.textContent?.trim()).toBe('OK');
      expect(panels()[1].querySelector('app-number-pad')).not.toBeNull();
      expect(panels()[2].querySelector('app-touchpad-surface .pad')).not.toBeNull();
    });

    it('no longer has a mode switch: no "Botões | Touchpad" chips and no swap of the ring', () => {
      expect(root.querySelector('.chip, .stage [aria-pressed]')).toBeNull();
      expect(root.querySelector('app-directional-ring')).not.toBeNull();
      expect(root.querySelector('app-touchpad-surface')).not.toBeNull();
    });

    it('the touchpad leaves a margin at the sides, so a page swipe can start outside it', () => {
      expect(panels()[2].classList.contains('touch')).toBe(true);
      expect(panels()[2].querySelector('.edge')?.getAttribute('aria-hidden')).toBe('true');
    });

    it('the numbers page has 0 to 9 and the source, and nothing else', () => {
      const second = panels()[1];
      const numbers = [...second.querySelectorAll('.num')].map((el) =>
        el.getAttribute('aria-label'),
      );
      expect(numbers).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 0].map((n) => `Número ${n}`));
      expect(second.querySelector('.source')?.textContent?.trim()).toBe('Origem');
      expect(second.querySelectorAll('button')).toHaveLength(11);
    });

    it.each([
      ['Número 0', 'NUM_0'],
      ['Número 7', 'NUM_7'],
    ])('%s sends %s', async (label, key) => {
      byLabel(label, panels()[1]).click();
      await fixture.whenStable();
      expect(store.sendKey).toHaveBeenCalledWith(key);
    });

    it('the source button only sends the key that opens the TV picker', async () => {
      panels()[1].querySelector<HTMLButtonElement>('.source')!.click();
      await fixture.whenStable();
      expect(store.sendKey).toHaveBeenCalledWith('INPUT');
    });
  });

  describe('paging', () => {
    beforeEach(enablePages);

    it('starts on the first page, with the others inert', () => {
      expect(current()).toEqual(['true', null, null]);
    });

    it('names the pages and the stage for the screen reader', () => {
      expect([...panels()].map((el) => el.getAttribute('aria-label'))).toEqual([
        'Página 1 de 3',
        'Página 2 de 3',
        'Página 3 de 3',
      ]);
      const pager = root.querySelector('.pager')!;
      expect(pager.getAttribute('tabindex')).toBe('0');
      expect(pager.getAttribute('aria-label')).toBe('Direções, Números e Touchpad');
    });

    it('the arrow keys, Home and End on the stage itself turn the page; on a button inside they do not', () => {
      const pager = root.querySelector<HTMLElement>('.pager')!;
      Object.defineProperty(pager, 'clientWidth', { value: 300 });
      const press = (key: string, target: Element = pager) => {
        const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        render();
        return event.defaultPrevented;
      };
      expect(press('ArrowRight')).toBe(true);
      expect(current()).toEqual([null, 'true', null]);
      expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ left: 300 }));
      expect(press('End')).toBe(true);
      expect(current()).toEqual([null, null, 'true']);
      expect(press('ArrowRight')).toBe(true);
      expect(current()).toEqual([null, null, 'true']);
      expect(press('Home')).toBe(true);
      expect(current()).toEqual(['true', null, null]);
      expect(press('ArrowLeft')).toBe(true);
      expect(current()).toEqual(['true', null, null]);
      expect(press('ArrowRight', panels()[0].querySelector('button')!)).toBe(false);
      expect(current()).toEqual(['true', null, null]);
      expect(press('a')).toBe(false);
    });

    it('puts the chosen page back in view when the tab comes back or the size changes', () => {
      const pager = root.querySelector<HTMLElement>('.pager')!;
      Object.defineProperty(pager, 'clientWidth', { value: 300 });
      let left = 0;
      Object.defineProperty(pager, 'scrollLeft', { get: () => left, configurable: true });
      pager.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      render();
      left = 300;
      pager.dispatchEvent(new Event('scroll'));
      scrollTo.mockClear();

      // O navegador perdeu a posição enquanto a aba estava em segundo plano.
      left = 0;
      document.dispatchEvent(new Event('visibilitychange'));
      expect(scrollTo).toHaveBeenLastCalledWith({ left: 300, behavior: 'auto' });

      scrollTo.mockClear();
      left = 270;
      window.dispatchEvent(new Event('pageshow'));
      expect(scrollTo).toHaveBeenLastCalledWith({ left: 300, behavior: 'auto' });

      // Já no lugar, nada é pedido.
      scrollTo.mockClear();
      left = 300;
      window.dispatchEvent(new Event('pageshow'));
      expect(scrollTo).not.toHaveBeenCalled();
    });

    it('remembers the page by name for the life of the tab and opens on it after a reload', async () => {
      const pager = root.querySelector<HTMLElement>('.pager')!;
      pager.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      render();
      await fixture.whenStable();
      expect(sessionStorage.getItem('uniover.tv.stage-page')).toBe('touchpad');

      const again = TestBed.createComponent(ControlPage);
      again.detectChanges();
      expect(current(again.nativeElement)).toEqual([null, null, 'true']);
    });

    it('works without storage (private mode) and ignores a nonsense saved value', () => {
      sessionStorage.setItem('uniover.tv.stage-page', '9');
      const again = TestBed.createComponent(ControlPage);
      expect(() => again.detectChanges()).not.toThrow();
      expect(current(again.nativeElement)).toEqual(['true', null, null]);
      const spy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
        throw new Error('blocked');
      });
      const third = TestBed.createComponent(ControlPage);
      expect(() => third.detectChanges()).not.toThrow();
      spy.mockRestore();
    });

    it('follows the scroll position and keeps the pages out of sight inert', () => {
      const pager = root.querySelector<HTMLElement>('.pager')!;
      expect(current()).toEqual(['true', null, null]);

      Object.defineProperty(pager, 'clientWidth', { value: 300 });
      Object.defineProperty(pager, 'scrollLeft', { value: 290, configurable: true });
      pager.dispatchEvent(new Event('scroll'));
      render();
      expect(current()).toEqual([null, 'true', null]);

      Object.defineProperty(pager, 'scrollLeft', { value: 600, configurable: true });
      pager.dispatchEvent(new Event('scroll'));
      render();
      expect(current()).toEqual([null, null, 'true']);
    });

    it('goes back to the directions when the page in view is turned off', () => {
      const pager = root.querySelector<HTMLElement>('.pager')!;
      pager.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
      render();
      expect(current()).toEqual([null, null, 'true']);
      TestBed.inject(TvPrefs).set({ showTouchpad: false });
      render();
      expect(panels()).toHaveLength(2);
      expect(current()).toEqual(['true', null]);
    });
  });
});

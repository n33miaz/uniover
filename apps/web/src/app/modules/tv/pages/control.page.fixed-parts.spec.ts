import { TestBed } from '@angular/core/testing';
import { FakeTvStore, HOT } from '../tv-test-kit';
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

  const render = () => renderControlPage(fixture);
  const byLabel = (label: string, scope: ParentNode = root) => byControlLabel(root, label, scope);
  const panels = (host: ParentNode = root) => host.querySelectorAll<HTMLElement>('.panel');
  /** Liga em Personalizar as duas páginas opcionais do palco (números e touchpad). */
  const enablePages = () => enableControlPages(fixture);

  beforeEach(() => {
    const setup = setupControlPage();
    store = setup.store;
    fixture = setup.fixture;
    root = setup.root;
  });

  describe('fixed parts', () => {
    it('has both pills and the six round buttons in three columns, with mute and keyboard above the pills', () => {
      expect(root.querySelectorAll('.pill')).toHaveLength(2);
      const round = root.querySelectorAll('.round-grid .round');
      expect(round).toHaveLength(6);
      expect([...round].map((el) => el.getAttribute('aria-label'))).toEqual([
        'Voltar',
        'Início da TV',
        'Configurações da TV',
        'Anterior',
        'Pausar',
        'Próxima',
      ]);
      expect(root.querySelector('.round-grid')!.getAttribute('data-cols')).toBe('3');
      // Mudo e Teclado saíram da grade: ficam na fileira menor de cima, sobre o volume e o canal.
      const aux = [...root.querySelectorAll('.aux-row .aux')].map((el) =>
        el.getAttribute('aria-label'),
      );
      expect(aux).toEqual(['Mudo', 'Teclado']);
      expect(root.querySelector('.round-grid [aria-label="Mudo"]')).toBeNull();
      expect(root.querySelector('.round-grid [aria-label="Teclado"]')).toBeNull();
      // Nenhuma tecla Menu (hambúrguer) sobra em lugar nenhum.
      expect(byLabel('Menu')).toBeNull();
    });

    it('has no page dots, with or without the optional pages', () => {
      expect(root.querySelector('app-page-dots, .dot')).toBeNull();
      enablePages();
      expect(panels()).toHaveLength(3);
      expect(root.querySelector('app-page-dots, .dot')).toBeNull();
    });

    it('keeps everything that is not directions, touchpad or numbers outside the part that slides', () => {
      enablePages();
      const fixed = ['.top', '.shortcuts', '.pill.volume', '.round-grid', '.aux-row'];
      for (const selector of fixed) {
        const element = root.querySelector(selector);
        expect(element, selector).not.toBeNull();
        expect(element!.closest('.pager'), selector).toBeNull();
      }
      expect(
        root.querySelectorAll('.pager .pill, .pager .round, .pager .shortcut, .pager .top'),
      ).toHaveLength(0);
      // O que desliza: as direções, o touchpad e os números.
      expect(root.querySelectorAll('.pager .seg')).toHaveLength(4);
      expect(root.querySelectorAll('.pager .pad')).toHaveLength(1);
      expect(root.querySelectorAll('.pager .num')).toHaveLength(10);
    });

    it('the keyboard button is a button that asks the page to open the Keyboard panel', () => {
      const opened = vi.fn();
      fixture.componentInstance.openKeyboard.subscribe(opened);
      const button = byLabel('Teclado');
      expect(button.tagName).toBe('BUTTON');
      expect(button.getAttribute('aria-haspopup')).toBe('dialog');
      expect(root.querySelector('a')).toBeNull();
      button.click();
      expect(opened).toHaveBeenCalledExactlyOnceWith(button);
    });

    it.each([
      ['Aumentar o volume', 'VOLUME_UP'],
      ['Diminuir o volume', 'VOLUME_DOWN'],
      ['Próximo canal', 'CHANNEL_UP'],
      ['Canal anterior', 'CHANNEL_DOWN'],
      ['Voltar', 'BACK'],
      ['Início da TV', 'HOME'],
      ['Mudo', 'MUTE'],
      ['Pausar', 'PLAY_PAUSE'],
      ['Anterior', 'MEDIA_PREVIOUS'],
      ['Próxima', 'MEDIA_NEXT'],
    ])('%s sends %s', async (label, key) => {
      byLabel(label).click();
      await fixture.whenStable();
      expect(store.sendKey).toHaveBeenCalledWith(key);
    });

    it('play/pause starts on pause (media playing), swaps after the TV takes the key, and goes back on another app', async () => {
      const playPause = () => root.querySelector<HTMLButtonElement>('.play-pause')!;
      expect(playPause().getAttribute('aria-label')).toBe('Pausar');
      expect(playPause().classList.contains('playing')).toBe(true);

      store.sendKey.mockResolvedValue(true);
      playPause().click();
      await fixture.whenStable();
      render();
      expect(store.sendKey).toHaveBeenCalledWith('PLAY_PAUSE');
      expect(playPause().getAttribute('aria-label')).toBe('Reproduzir');
      expect(playPause().classList.contains('playing')).toBe(false);

      // A TV recusou: o desenho fica como estava.
      store.sendKey.mockResolvedValue(false);
      playPause().click();
      await fixture.whenStable();
      render();
      expect(playPause().getAttribute('aria-label')).toBe('Reproduzir');

      // Outro app na TV: a mídia do anterior não vale mais, volta ao pausar (tocando).
      store.state.set({ ...HOT, app: 'com.outro.app' });
      render();
      expect(playPause().getAttribute('aria-label')).toBe('Pausar');
    });

    it('mute shows its state after the TV takes the key: pressed, highlighted and the volume pill greyed', async () => {
      const mute = () => byLabel('Mudo');
      const pill = () => root.querySelector('.pill.volume')!;
      expect(mute().getAttribute('aria-pressed')).toBe('false');
      expect(pill().classList.contains('muted')).toBe(false);

      store.sendKey.mockResolvedValue(true);
      mute().click();
      await fixture.whenStable();
      render();
      expect(mute().getAttribute('aria-pressed')).toBe('true');
      expect(mute().classList.contains('active')).toBe(true);
      expect(pill().classList.contains('muted')).toBe(true);

      // Mexer no volume tira o mudo na TV: o desenho acompanha.
      byLabel('Aumentar o volume').click();
      await fixture.whenStable();
      render();
      expect(mute().getAttribute('aria-pressed')).toBe('false');
      expect(pill().classList.contains('muted')).toBe(false);
    });

    it('shows the volume from the state, and one dash per digit where the number would be without a reading', () => {
      const level = () => root.querySelector('.level[role="img"]')!;
      expect(level().getAttribute('aria-label')).toBe('Volume 22');
      expect(level().textContent).toContain('22');
      expect(level().querySelector('.unread')).toBeNull();

      store.state.set({ ...HOT, volume: null });
      render();
      expect(level().getAttribute('aria-label')).toBe('Volume sem leitura');
      // The last reading of this TV had two digits: two dashes keep the place of the number.
      expect(level().querySelector('.unread')?.textContent?.trim()).toBe('––');

      store.state.set({ ...HOT, volume: 7 });
      render();
      store.state.set({ ...HOT, volume: null });
      render();
      expect(level().querySelector('.unread')?.textContent?.trim()).toBe('–');

      store.state.set(null);
      render();
      expect(level().getAttribute('aria-label')).toBe('Volume sem leitura');
    });

    it('keeps the dashes when the volume cannot be read', () => {
      const level = () => root.querySelector('.level[role="img"]')!;
      store.state.set({ ...HOT, volume: null });
      render();
      expect(level().getAttribute('aria-label')).toBe('Volume sem leitura');
      expect(level().querySelector('.unread')).not.toBeNull();
      expect(level().querySelector('.unread')?.textContent).toMatch(/^–+$/);

      store.state.set({ ...HOT, volume: 30 });
      render();
      expect(level().textContent).toContain('30');
    });

    it('has no voice button and no timer', () => {
      const text = root.textContent ?? '';
      expect(root.innerHTML.toLowerCase()).not.toContain('microfone');
      expect(text).not.toMatch(/30 min/);
      expect(text).not.toMatch(/\bPC\b/);
    });
  });
});

import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TvNoticeBoard } from '../data/tv-notice-board';
import { TvPrefs } from '../data/tv-prefs';
import { TvSelection } from '../data/tv-selection';
import { FakeTvStore, HOT, makeShortcut, makeTv, pngIcon } from '../tv-test-kit';
import { ControlPage } from './control.page';
import {
  byControlLabel,
  controlShortcutNames,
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
  /** O atalho é o ícone do app: o nome está no nome acessível do botão (o `+` do fim da fileira não é atalho). */
  const shortcutNames = () => controlShortcutNames(root);

  beforeEach(() => {
    const setup = setupControlPage();
    store = setup.store;
    fixture = setup.fixture;
    root = setup.root;
    scrollTo = setup.scrollTo;
  });

  describe('with the server out of reach', () => {
    const notice = () => TestBed.inject(TvNoticeBoard).current();

    it.each(['offline', 'waking'] as const)('says it in one quiet line (server %s)', (link) => {
      expect(notice()).toBeNull();
      store.link.set(link);
      expect(notice()).toMatchObject({ level: 'info', label: 'Sem Conexão' });
      expect(notice()?.detail).toContain('mesma rede');
      expect(notice()?.button).toBeUndefined();
      store.link.set('ok');
      expect(notice()).toBeNull();
    });

    it('leaves the line to the state of the TV when the remote does not work', () => {
      store.link.set('offline');
      store.status.set('offline');
      expect(notice()).toBeNull();
    });
  });

  describe('top row', () => {
    it('has only the favourite shortcuts in the top row: the Apps button lives in the page header', () => {
      const row = root.querySelector('.top')!;
      expect(row.firstElementChild?.matches('ul.shortcuts')).toBe(true);
      expect(root.querySelector('.apps-chip')).toBeNull();
      expect(root.querySelector('button[aria-label="Apps da TV"]')).toBeNull();
      // Nada além da lista de atalhos: nem o chip antigo, nem a dica (que só aparece com a fileira vazia).
      expect([...row.children].map((child) => child.tagName)).toEqual(['UL']);
      expect(row.querySelector('.hint')).toBeNull();
      expect(row.querySelectorAll('.shortcut:not(.add)')).toHaveLength(3);
    });

    it('shows the enabled shortcuts as "Atalho n" when nothing else names them, never the package', () => {
      expect(shortcutNames()).toEqual(['Atalho 1', 'Atalho 2', 'Atalho 3']);
      expect(root.textContent).not.toContain('pacote.app');
    });

    it('shows the app icon on the chip, not its name, and still opens the app', () => {
      store.shortcuts.set([
        makeShortcut(1, { tvLabel: 'Spotify', iconDataUri: pngIcon(96, 96) }),
        makeShortcut(2),
      ]);
      render();
      expect(root.querySelectorAll('.shortcut img')).toHaveLength(1);
      expect(root.querySelectorAll('.shortcut .name')).toHaveLength(0);
      expect(root.querySelector('.shortcut')!.textContent?.trim()).toBe('');
      expect(shortcutNames()).toEqual(['Spotify', 'Atalho 2']);
    });

    it('names a chip by the owner name, then by the name the agent publishes, then "Atalho n"', () => {
      store.shortcuts.set([
        makeShortcut(1, { customLabel: 'Sala', tvLabel: 'YouTube' }),
        makeShortcut(2, { tvLabel: 'Spotify' }),
        makeShortcut(3),
      ]);
      render();
      expect(shortcutNames()).toEqual(['Sala', 'Spotify', 'Atalho 3']);
    });

    it('keeps the order the API gave (by position), uses the owner name and hides the disabled ones', () => {
      store.shortcuts.set([
        makeShortcut(1, { customLabel: 'Sala' }),
        makeShortcut(2, { enabled: false }),
        makeShortcut(3),
        makeShortcut(5),
        makeShortcut(4, { customLabel: 'Quarto' }),
      ]);
      render();
      // A ordem é a da lista do store (que já vem ordenada por posição); o controle não reordena.
      expect(shortcutNames()).toEqual(['Sala', 'Atalho 3', 'Atalho 5', 'Quarto']);
      // No fim, o azulejo de escolher apps: o dono edita os atalhos e a TV informou apps instalados.
      expect(root.querySelector('.shortcut.add')).not.toBeNull();
    });

    it('opens a shortcut on tap, only when the remote can send', () => {
      root.querySelector<HTMLButtonElement>('.shortcut')!.click();
      expect(store.launch).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }));

      store.canSend.set(false);
      render();
      const first = root.querySelector<HTMLButtonElement>('.shortcut')!;
      expect(first.getAttribute('aria-disabled')).toBe('true');
      expect(first.disabled).toBe(false); // continua focável: a faixa rolável precisa de algo que o teclado alcance
      first.click();
      expect(store.launch).toHaveBeenCalledTimes(1);
    });

    it('without tv:launch the shortcuts are figures: no button, nothing opens, no vibration', () => {
      TestBed.inject(SessionState).setUser({
        id: '1',
        email: 'a@b.c',
        displayName: 'Alice',
        role: 'guest',
        permissions: ['module:tv', 'tv:control'],
      });
      render();
      expect(root.querySelectorAll('button.shortcut')).toHaveLength(0);
      const figures = root.querySelectorAll<HTMLElement>('.shortcut.still');
      expect(figures).toHaveLength(3);
      figures[0].click();
      expect(store.launch).not.toHaveBeenCalled();
      // O controle em si segue inteiro: só os atalhos perderam o toque.
      expect(byLabel('Mudo')).not.toBeNull();
    });

    it('gives a short vibration when a shortcut opens an app, and none when it cannot send', () => {
      const vibrateSpy = vi.fn();
      Object.defineProperty(navigator, 'vibrate', { value: vibrateSpy, configurable: true });
      vi.stubGlobal('matchMedia', () => ({ matches: false }));
      try {
        root.querySelector<HTMLButtonElement>('.shortcut')!.click();
        expect(vibrateSpy).toHaveBeenCalledTimes(1);
        store.canSend.set(false);
        render();
        root.querySelector<HTMLButtonElement>('.shortcut')!.click();
        expect(vibrateSpy).toHaveBeenCalledTimes(1);
      } finally {
        vi.unstubAllGlobals();
        Reflect.deleteProperty(navigator, 'vibrate');
      }
    });

    it('with no shortcuts the row shows a quiet hint where to pin apps, not an error and not a button', () => {
      // A TV tem apps, nenhum no controle (e a faixa sem medida não sugere nenhum).
      store.shortcuts.set([makeShortcut(1, { enabled: false })]);
      render();
      expect(root.querySelectorAll('.shortcut')).toHaveLength(0);
      expect(root.querySelector('.shortcuts')).toBeNull();
      expect(root.querySelector('.top .hint')?.textContent?.trim()).toBe(
        'Fixe apps aqui: abra o menu, no topo.',
      );
      expect(root.querySelector('.top .hint')!.closest('button, a')).toBeNull();
      expect(root.textContent).not.toMatch(/sem atalhos/i);
    });

    it('says nothing while the list is still loading', () => {
      store.shortcuts.set(null);
      render();
      expect(root.querySelector('.top')?.textContent?.trim()).toBe('');
      expect(root.querySelector('.top .hint')).toBeNull();
    });

    it('no touchpad chip or button is left in the top row', () => {
      expect(root.querySelector('.square, .modes')).toBeNull();
      expect(root.querySelector('.top')?.textContent).not.toMatch(/touchpad/i);
      expect(byLabel('Trocar para o modo touchpad')).toBeNull();
    });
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

  it('every key button is disabled when the remote cannot send', () => {
    enablePages();
    store.canSend.set(false);
    render();
    const keyButtons = root.querySelectorAll(
      '.pill-btn, .round-grid button.round, .aux, .num, .source',
    );
    expect(keyButtons.length).toBeGreaterThan(20);
    // Teclado é a exceção: abrir o painel não manda nada à TV (ver abaixo).
    const sending = [...keyButtons].filter(
      (button) => button.getAttribute('aria-label') !== 'Teclado',
    );
    for (const button of sending) expect(button.hasAttribute('disabled')).toBe(true);
  });

  it('the keyboard button is not a key: it stays focusable and opens the panel that explains why it cannot send, but looks off', () => {
    expect(byLabel('Teclado').classList.contains('off')).toBe(false);
    store.canSend.set(false);
    render();
    const keyboard = byLabel('Teclado');
    expect(keyboard.hasAttribute('disabled')).toBe(false);
    // Apagado como os demais botões de comando: nada ali parece pronto para mandar texto à TV.
    expect(keyboard.classList.contains('off')).toBe(true);
    store.canSend.set(true);
    render();
    expect(byLabel('Teclado').classList.contains('off')).toBe(false);
  });

  describe('what the TV in use can do', () => {
    const prefs = () => TestBed.inject(TvPrefs);
    const roundLabels = () =>
      [...root.querySelectorAll('.round-grid .round')].map((el) => el.getAttribute('aria-label'));
    const cols = () => root.querySelector('.round-grid')!.getAttribute('data-cols');
    const useTv = (overrides: Parameters<typeof makeTv>[1]) => {
      TestBed.inject(TvSelection).setTvs([makeTv('tv', { isDefault: true, ...overrides })]);
      render();
    };
    // Um agente de antes de declarar teclas: só tem as Entradas, que o contrato antigo já trazia.
    const SAMSUNG = { kind: 'samsung', capabilities: ['tv.remote', 'tv.kind.samsung'] } as const;

    afterEach(() => localStorage.clear());

    it('has no Keyboard button on a TV that does not take text, and the round grid stays whole', () => {
      useTv(SAMSUNG);
      expect(byLabel('Teclado')).toBeNull();
      // O mudo segue sobre o volume; o lugar do Teclado, sobre o canal, fica vazio.
      expect(root.querySelectorAll('.aux-row .aux')).toHaveLength(1);
      expect(roundLabels()).toEqual([
        'Voltar',
        'Início da TV',
        'Configurações da TV',
        'Anterior',
        'Pausar',
        'Próxima',
      ]);
      expect(cols()).toBe('3');
    });

    it('keeps the Keyboard on an Android, whatever else it lacks, and adds nothing to a full grid', () => {
      useTv({ capabilities: ['tv.remote', 'tv.kind.android', 'tv.key.v3', 'tv.key.INPUT'] });
      expect(byLabel('Teclado')).not.toBeNull();
      expect(roundLabels()).toHaveLength(6);
    });

    it('without the media keys the grid is one row of three, on a Samsung too', () => {
      useTv(SAMSUNG);
      prefs().set({ showMedia: false });
      render();
      expect(roundLabels()).toEqual(['Voltar', 'Início da TV', 'Configurações da TV']);
      expect(cols()).toBe('3');
      prefs().set({ pillLayout: 'row' });
      render();
      expect(cols()).toBe('3');
    });

    describe('the gear', () => {
      it('opens the TV settings screen where the agent can (Android TV)', async () => {
        useTv({ capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1'] });
        byLabel('Configurações da TV').click();
        await fixture.whenStable();
        expect(store.openSettings).toHaveBeenCalledExactlyOnceWith('SETTINGS');
        expect(store.sendKey).not.toHaveBeenCalled();
      });

      it('sends the key that opens the settings menu on a Samsung', async () => {
        useTv(SAMSUNG);
        byLabel('Configurações da TV').click();
        await fixture.whenStable();
        expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('MENU');
        expect(store.openSettings).not.toHaveBeenCalled();
      });

      it('sends nothing while the remote cannot send', async () => {
        useTv({ capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.settings.open.v1'] });
        store.canSend.set(false);
        render();
        byLabel('Configurações da TV').click();
        await fixture.whenStable();
        expect(store.openSettings).not.toHaveBeenCalled();
        expect(byLabel('Configurações da TV').classList.contains('off')).toBe(true);
      });
    });

    describe('extra buttons', () => {
      const FULL_SAMSUNG = {
        kind: 'samsung',
        capabilities: [
          'tv.remote',
          'tv.kind.samsung',
          'tv.key.v3',
          ...['INPUT', 'GUIDE', 'INFO', 'TOOLS', 'RED', 'BLUE', 'PLAY'].map(
            (key) => `tv.key.${key}`,
          ),
        ],
      } as const;
      const extras = () => roundLabels().slice(6);

      it('adds no extra key to the full grid of a Samsung by default', () => {
        useTv(FULL_SAMSUNG);
        expect(extras()).toEqual([]);
        expect(root.querySelectorAll('.round-grid .round')).toHaveLength(6);
      });

      it('shows the keys the person chose, in the grid and by their names, with the row completed', () => {
        useTv(FULL_SAMSUNG);
        prefs().set({ extraKeys: ['GUIDE'] });
        render();
        expect(extras()).toEqual(['Guia', 'Entradas', 'Informações']);
        prefs().set({ extraKeys: ['RED', 'BLUE'] });
        render();
        expect(extras()).toEqual(['Vermelho', 'Azul', 'Entradas']);
        expect(roundLabels().length % 3).toBe(0);
      });

      it('draws a colour key as a coloured disc, an icon key as its icon and the others as a short word', () => {
        useTv(FULL_SAMSUNG);
        prefs().set({ extraKeys: ['RED', 'PLAY', 'TOOLS'] });
        render();
        const faces = [...root.querySelectorAll('.round-grid .round')].slice(6);
        expect(faces[0]!.querySelector('.swatch')?.getAttribute('data-color')).toBe('red');
        expect(faces[1]!.querySelector('app-tv-icon')).not.toBeNull();
        expect(faces[2]!.querySelector('.word')?.textContent).toBe('Ferram.');
      });

      it('sends the extra key the button names', () => {
        useTv(FULL_SAMSUNG);
        prefs().set({ extraKeys: ['GUIDE'] });
        render();
        byLabel('Guia').click();
        expect(store.sendKey).toHaveBeenCalledWith('GUIDE');
      });

      it('keeps every combination of options without an empty cell', () => {
        useTv(FULL_SAMSUNG);
        for (const buttonSize of ['compact', 'comfortable', 'large'] as const) {
          for (const showMedia of [true, false]) {
            for (const pillLayout of ['sides', 'row'] as const) {
              for (const extraKeys of [null, ['BLUE'], ['RED', 'BLUE', 'GUIDE']] as const) {
                prefs().set({ buttonSize, showMedia, pillLayout, extraKeys });
                render();
                const columns = Number(cols());
                expect(roundLabels().length % columns).toBe(0);
              }
            }
          }
        }
      });
    });

    it('does not hide anything while nothing is known about the TV (agent off)', () => {
      useTv({ kind: null, capabilities: [], online: false });
      expect(byLabel('Teclado')).not.toBeNull();
    });
  });
});

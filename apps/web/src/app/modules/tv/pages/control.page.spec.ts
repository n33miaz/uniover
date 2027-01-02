import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../../core/session/session-state';
import { TvNoticeBoard } from '../data/tv-notice-board';
import { FakeTvStore, makeShortcut, pngIcon } from '../tv-test-kit';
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

  const render = () => renderControlPage(fixture);
  const byLabel = (label: string, scope: ParentNode = root) => byControlLabel(root, label, scope);
  /** Liga em Personalizar as duas páginas opcionais do palco (números e touchpad). */
  const enablePages = () => enableControlPages(fixture);
  /** O atalho é o ícone do app: o nome está no nome acessível do botão (o `+` do fim da fileira não é atalho). */
  const shortcutNames = () => controlShortcutNames(root);

  beforeEach(() => {
    const setup = setupControlPage();
    store = setup.store;
    fixture = setup.fixture;
    root = setup.root;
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
});

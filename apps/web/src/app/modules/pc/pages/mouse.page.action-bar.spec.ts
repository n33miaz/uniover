import { TestBed } from '@angular/core/testing';
import { PcArmed } from '../data/pc-armed';
import { type FakePcStore } from '../pc-test-kit';
import { MousePage } from './mouse.page';
import { useMousePage } from './mouse.page-test-kit';

describe('MousePage', () => {
  let store: FakePcStore;
  let fixture: ReturnType<typeof TestBed.createComponent<MousePage>>;
  let root: HTMLElement;
  const page = useMousePage();
  const { pad, tapKeyboard, barKey } = page;

  beforeEach(() => {
    ({ store, fixture, root } = page);
  });

  describe('action bar and key panel', () => {
    const bar = barKey;
    const panelKey = (name: string) =>
      [...root.querySelectorAll<HTMLButtonElement>('app-pc-key-panel button')].find(
        (b) => b.textContent?.trim() === name || b.getAttribute('aria-label') === name,
      )!;
    const settle = () => fixture.detectChanges();
    const row = () => root.querySelector('app-pc-action-bar');
    /** As teclas saem em fila, uma por vez: deixa a resposta de cada uma voltar. */
    const flush = async () => {
      for (let round = 0; round < 8; round++) await Promise.resolve();
    };

    it('Enter, Esc and Tab are one touch away from the surface', async () => {
      bar('Enter').click();
      await flush();
      bar('Esc (Escape)').click();
      await flush();
      bar('Tab').click();
      await flush();
      expect(store.sendKey.mock.calls).toEqual([
        ['ENTER', []],
        ['ESCAPE', []],
        ['TAB', []],
      ]);
    });

    it('Backspace acts on touch, and a keyboard activation acts once', () => {
      bar('Apagar').dispatchEvent(new MouseEvent('click', { detail: 0, bubbles: true }));
      expect(store.sendKey.mock.calls).toEqual([['BACKSPACE', []]]);
      // O clique que o dedo gera depois do toque (detail 1) não repete a ação.
      bar('Apagar').dispatchEvent(new MouseEvent('click', { detail: 1, bubbles: true }));
      expect(store.sendKey).toHaveBeenCalledTimes(1);
    });

    it('holding Backspace repeats, but never queues more than two keys while none is answered', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
      try {
        let answer!: () => void;
        store.sendKey.mockImplementation(
          () => new Promise((resolve) => (answer = () => resolve(null))),
        );
        bar('Apagar').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
        expect(store.sendKey).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(420);
        vi.advanceTimersByTime(3_000);
        bar('Apagar').dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
        // Uma tecla em voo e uma na fila: o resto das repetições pulou a rodada.
        answer();
        await flush();
        answer();
        await flush();
        expect(store.sendKey).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('the panel opens over the surface, and an armed key goes with the next one and lets go', () => {
      expect(root.querySelector('app-pc-key-panel')).toBeNull();
      bar('Mais teclas').click();
      settle();
      expect(bar('Mais teclas').getAttribute('aria-expanded')).toBe('true');
      const ctrl = () =>
        [...row()!.querySelectorAll<HTMLButtonElement>('.mods button')].find(
          (key) => key.textContent?.trim() === 'Ctrl',
        )!;
      ctrl().click();
      settle();
      expect(ctrl().getAttribute('aria-pressed')).toBe('true');
      expect(root.querySelector('.armed')?.textContent).toContain('Ctrl');

      bar('Tab').click();
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('TAB', ['CTRL']);
      settle();
      expect(root.querySelector('.armed')).toBeNull();
      expect(ctrl().getAttribute('aria-pressed')).toBe('false');
    });

    it('the panel has navigation keys and the function row opens on Fn', async () => {
      bar('Mais teclas').click();
      settle();
      panelKey('Seta para cima').dispatchEvent(
        new MouseEvent('click', { detail: 0, bubbles: true }),
      );
      await flush();
      panelKey('Home (início da linha)').dispatchEvent(
        new MouseEvent('click', { detail: 0, bubbles: true }),
      );
      await flush();
      expect(store.sendKey.mock.calls).toEqual([
        ['UP', []],
        ['HOME', []],
      ]);
      expect(panelKey('F5')).toBeUndefined();
      panelKey('Fn').click();
      settle();
      panelKey('F5').click();
      await flush();
      expect(store.sendKey).toHaveBeenLastCalledWith('F5', []);
      bar('Mais teclas').click();
      settle();
      expect(root.querySelector('app-pc-key-panel')).toBeNull();
    });

    it('the panel keys carry the armed keys from the shared owner', () => {
      TestBed.inject(PcArmed).toggle('ALT');
      bar('Mais teclas').click();
      settle();
      panelKey('Fn').click();
      settle();
      panelKey('F4').click();
      expect(store.sendKey).toHaveBeenCalledExactlyOnceWith('F4', ['ALT']);
    });

    it('shows the failure of a key for a moment', async () => {
      store.sendKey.mockResolvedValueOnce({ kind: 'offline', message: 'O PC está desconectado.' });
      bar('Enter').click();
      await flush();
      settle();
      expect(root.querySelector('.toast.ui-notice.bad')?.getAttribute('role')).toBe('alert');
      expect(root.querySelector('.toast')?.textContent).toContain('O PC está desconectado.');
    });

    it('one notice at a time: this one is the newest while shown, and a new failure of the module replaces it', async () => {
      // A falha que a casca já contava continua a mesma: o aviso desta tela (mais novo) fica, e a casca esconde o dela.
      store.notice.set({ kind: 'offline', message: 'O PC está desconectado.' });
      store.sendKey.mockResolvedValueOnce({ kind: 'offline', message: 'O PC está desconectado.' });
      bar('Enter').click();
      await flush();
      settle();
      expect(root.querySelectorAll('.toast')).toHaveLength(1);
      expect(fixture.componentInstance.toastShown()).toBe(true);
      // Uma falha nova da casca (no mesmo lugar, acima da barra) tira o desta tela: nada empilhado.
      store.notice.set({ kind: 'timeout', message: 'O PC não respondeu a tempo.' });
      settle();
      expect(root.querySelectorAll('.toast')).toHaveLength(0);
      expect(fixture.componentInstance.toastShown()).toBe(false);
    });

    it('a typed text that may have been lost says so, and a key that timed out leaves it to the failure notice', async () => {
      const field = root.querySelector<HTMLTextAreaElement>('app-pc-live-keyboard textarea')!;
      store.sendText.mockResolvedValueOnce({
        kind: 'timeout',
        message: 'O PC não respondeu a tempo.',
      });
      field.value += 'oi';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      await flush();
      settle();
      expect(root.querySelector('.toast')?.textContent).toContain(
        'Parte do texto pode não ter chegado.',
      );

      store.sendKey.mockResolvedValueOnce({
        kind: 'timeout',
        message: 'O PC não respondeu a tempo.',
      });
      bar('Enter').click();
      await flush();
      expect(store.sendKey).toHaveBeenCalled();
    });

    it('when the PC goes away while typing, the row leaves with the keyboard', () => {
      bar('Teclado');
      store.phase.set('offline');
      settle();
      expect(row()).toBeNull();
      expect(store.sendKey).not.toHaveBeenCalled();
    });

    it('the keyboard button opens the phone keyboard on the hidden field and closes it again', () => {
      const field = root.querySelector<HTMLTextAreaElement>('app-pc-live-keyboard textarea')!;
      expect(row()).toBeNull();
      tapKeyboard();
      expect(document.activeElement).toBe(field);
      settle();
      expect(bar('Teclado').getAttribute('aria-pressed')).toBe('true');
      tapKeyboard();
      settle();
      expect(document.activeElement).not.toBe(field);
      expect(row()).toBeNull();
    });

    it('touching a key of the bar keeps the phone keyboard open', () => {
      const field = root.querySelector<HTMLTextAreaElement>('app-pc-live-keyboard textarea')!;
      tapKeyboard();
      settle();
      // O toque na tecla avisa antes de o foco sair, e o clique o devolve.
      bar('Tab').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      field.blur();
      bar('Tab').click();
      expect(document.activeElement).toBe(field);
      // Fechado de propósito, tocar numa tecla (ainda à vista neste quadro) não o reabre.
      const tab = bar('Tab');
      tapKeyboard();
      expect(document.activeElement).not.toBe(field);
      tab.click();
      expect(document.activeElement).not.toBe(field);
    });

    it('the keyboard button closes the keyboard even if the touch took the focus away first', () => {
      const field = root.querySelector<HTMLTextAreaElement>('app-pc-live-keyboard textarea')!;
      tapKeyboard();
      settle();
      expect(bar('Teclado').getAttribute('aria-pressed')).toBe('true');
      // Android: o toque tira o foco do campo antes do clique.
      bar('Teclado').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      field.blur();
      bar('Teclado').click();
      settle();
      expect(row()).toBeNull();
      expect(document.activeElement).not.toBe(field);
    });

    it('the pointerdown of the keyboard button is not left to the browser (it would move the focus)', () => {
      const event = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
      bar('Teclado').dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });

    it('when the system closes the keyboard, the row goes away and a late touch on its key does not reopen it', () => {
      const field = root.querySelector<HTMLTextAreaElement>('app-pc-live-keyboard textarea')!;
      const tab = bar('Tab');
      field.blur();
      settle();
      expect(row()).toBeNull();
      tab.click();
      expect(document.activeElement).not.toBe(field);
    });

    it('with a physical keyboard, Esc goes from the field to the row, which stays while the focus is in it', () => {
      const field = root.querySelector<HTMLTextAreaElement>('app-pc-live-keyboard textarea')!;
      const esc = () =>
        field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      tapKeyboard();
      settle();
      esc();
      settle();
      expect(document.activeElement).toBe(root.querySelector('app-pc-action-bar button'));
      expect(store.sendKey).not.toHaveBeenCalled();

      bar('Esc (Escape)').focus();
      bar('Esc (Escape)').click();
      settle();
      expect(store.sendKey).toHaveBeenCalledOnce();
      expect(document.activeElement).toBe(bar('Esc (Escape)'));

      field.focus();
      settle();
      expect(row()).not.toBeNull();
      esc();
      pad().focus();
      settle();
      expect(row()).toBeNull();
    });

    it('opening the shortcuts sheet or the settings closes the keyboard mode', async () => {
      tapKeyboard();
      settle();
      expect(bar('Teclado').getAttribute('aria-pressed')).toBe('true');
      bar('Atalhos').click();
      await fixture.whenStable();
      settle();
      expect(row()).toBeNull();
    });

    it('with the keyboard open, the armed keys get a row above the bar', () => {
      expect(root.querySelector('app-pc-action-bar .mods')).toBeNull();
      tapKeyboard();
      settle();
      const mods = [...root.querySelectorAll<HTMLButtonElement>('app-pc-action-bar .mods button')];
      expect(mods.map((b) => b.textContent?.trim())).toEqual(['Ctrl', 'Shift', 'Alt', 'Win']);
      mods[0].click();
      settle();
      expect(mods[0].getAttribute('aria-pressed')).toBe('true');
      expect(root.querySelector('.armed')?.textContent).toContain('Ctrl');
    });

    it('typing on the phone keyboard reaches the PC at once', () => {
      const field = root.querySelector<HTMLTextAreaElement>('app-pc-live-keyboard textarea')!;
      field.value += 'ok';
      field.dispatchEvent(new Event('input', { bubbles: true }));
      expect(store.sendText).toHaveBeenCalledExactlyOnceWith('ok');
    });

    it('the shortcuts button opens the shortcuts sheet over the mouse, and the sheet closes again', async () => {
      expect(root.querySelector('app-pc-shortcut-sheet')).toBeNull();
      bar('Atalhos').click();
      await fixture.whenStable();
      settle();
      expect(bar('Atalhos').getAttribute('aria-expanded')).toBe('true');
      const dialog = root.querySelector('app-pc-shortcut-sheet dialog')!;
      expect(dialog.hasAttribute('open')).toBe(true);
      root
        .querySelector<HTMLButtonElement>('app-pc-shortcut-sheet [data-shortcut="copy"]')!
        .click();
      await flush();
      expect(store.sendKey).toHaveBeenCalledWith('C', ['CTRL']);
      expect(root.querySelector('app-pc-shortcut-sheet dialog')?.hasAttribute('open')).toBe(true);
      root
        .querySelector<HTMLButtonElement>('app-pc-shortcut-sheet button[aria-label="Fechar"]')!
        .click();
      settle();
      await fixture.whenStable();
      settle();
      expect(root.querySelector('app-pc-shortcut-sheet')).toBeNull();
    });

    it('the row of Media in the shortcuts asks the shell for Media', async () => {
      let asked = 0;
      fixture.componentInstance.mediaAsked.subscribe(() => asked++);
      bar('Atalhos').click();
      await fixture.whenStable();
      settle();
      root.querySelector<HTMLButtonElement>('app-pc-shortcut-sheet .media')!.click();
      settle();
      expect(asked).toBe(1);
      expect(root.querySelector('app-pc-shortcut-sheet')).toBeNull();
    });
  });
});

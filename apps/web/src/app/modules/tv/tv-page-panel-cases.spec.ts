import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { TvSelection } from './data/tv-selection';
import { TvPage } from './tv-page';
import { mountTvPage, resetTvPage, tvPageActions } from './tv-page-group-cases-kit';
import { FakeTvStore, makeTv } from './tv-test-kit';

describe('TvPage', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const { render, byLabel, dialogs, menuButton, menuRow, openApps, customizeSheet } =
    tvPageActions(() => ({ fixture, root }));
  const line = () => root.querySelector<HTMLElement>('.tv-notice.shown');

  beforeEach(async () => {
    ({ store, fixture, root } = await mountTvPage());
  });

  afterEach(resetTvPage);
  describe('floating panels', () => {
    it('start closed', () => {
      expect(dialogs()).toHaveLength(0);
    });

    it('the Apps row of the menu opens the Apps panel, which Fechar closes, giving the focus back to the three dots', async () => {
      const dots = menuButton();
      dots.focus();
      await openApps();
      expect(dialogs()).toHaveLength(1);
      expect(dialogs()[0].hasAttribute('open')).toBe(true);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Apps da TV');
      expect(root.querySelector('app-tv-apps-modal')).not.toBeNull();
      expect(root.querySelector('app-tv-menu')).toBeNull();

      root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click();
      await render();
      expect(dialogs()).toHaveLength(0);
      expect(document.activeElement).toBe(dots);
    });

    it('the Mais botões row of the menu opens the panel with the keys left off the main screen', async () => {
      menuButton().click();
      await render();
      menuRow('Mais botões').click();
      await render();
      await render();
      expect(dialogs()).toHaveLength(1);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Mais botões');
      expect(root.querySelector('app-tv-more-keys')).not.toBeNull();
      expect(root.querySelector('app-tv-menu')).toBeNull();
      root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click();
      await render();
      expect(dialogs()).toHaveLength(0);
    });

    describe('the Teclado bar', () => {
      const bar = () => root.querySelector<HTMLElement>('app-tv-keyboard');
      const field = () => bar()!.querySelector('input')!;
      const press = (target: Element) => {
        const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        return event.defaultPrevented;
      };

      it('has the focus in the field when the handler of the tap returns, with nothing awaited', () => {
        byLabel('Teclado').click();
        expect(bar()).not.toBeNull();
        expect(document.activeElement).toBe(field());
      });

      it('leaves the remote alive: a key goes to the TV, the bar stays and the field keeps the focus', async () => {
        byLabel('Teclado').click();
        await render();
        expect(root.querySelector('.tv')!.closest('[inert]')).toBeNull();
        expect(root.querySelector('app-tv-control')!.closest('[inert]')).toBeNull();
        expect(dialogs()).toHaveLength(0);
        for (const [name, key] of [
          ['Para cima', 'UP'],
          ['Voltar', 'BACK'],
          ['Aumentar o volume', 'VOLUME_UP'],
        ]) {
          expect(press(byLabel(name))).toBe(true);
          byLabel(name).click();
          expect(store.sendKey).toHaveBeenLastCalledWith(key);
        }
        await render();
        expect(document.activeElement).toBe(field());
      });

      it('does not touch the press of a key when the field does not have the focus', async () => {
        expect(press(byLabel('Mudo'))).toBe(false);
        byLabel('Teclado').click();
        await render();
        field().blur();
        expect(press(byLabel('Mudo'))).toBe(false);
      });

      it('comes before the remote in the document, and what it covers takes no focus', async () => {
        byLabel('Teclado').click();
        await render();
        const order = bar()!.compareDocumentPosition(root.querySelector('.tv')!);
        expect(order & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
        expect(root.querySelector('header')!.hasAttribute('inert')).toBe(true);
        bar()!.querySelector<HTMLButtonElement>('button[aria-label="Pronto, fechar"]')!.click();
        await render();
        expect(root.querySelector('header')!.hasAttribute('inert')).toBe(false);
      });

      it.each(['Fechar', 'Esc'])(
        '%s closes it and gives the focus back to the key',
        async (way) => {
          const key = byLabel('Teclado');
          key.click();
          await render();
          if (way === 'Esc') {
            field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          } else
            bar()!.querySelector<HTMLButtonElement>('button[aria-label="Pronto, fechar"]')!.click();
          await render();
          expect(bar()).toBeNull();
          expect(document.activeElement).toBe(key);
        },
      );

      it('another tap on the key closes it, with the field out of focus', async () => {
        const key = byLabel('Teclado');
        key.click();
        await render();
        const before = field();
        expect(press(key)).toBe(false);
        key.click();
        expect(document.activeElement).not.toBe(before);
        await render();
        expect(bar()).toBeNull();
        expect(document.activeElement).toBe(key);
        expect(key.getAttribute('aria-expanded')).toBe('false');
      });

      it('a third tap opens it again, with the field focused inside the tap', async () => {
        const key = byLabel('Teclado');
        key.click();
        key.click();
        key.click();
        expect(document.activeElement).toBe(field());
        await render();
        expect(root.querySelectorAll('app-tv-keyboard')).toHaveLength(1);
        expect(key.getAttribute('aria-expanded')).toBe('true');
      });

      it('a text that fails raises no notice, and a key that fails still does', async () => {
        store.sendText.mockResolvedValue({
          kind: 'timeout',
          message: 'O texto falhou.',
          retryAfterSeconds: null,
          help: 'timeout',
        });
        byLabel('Teclado').click();
        await render();
        field().value = 'bat';
        field().dispatchEvent(new Event('input'));
        await render();
        expect(line()).toBeNull();
        store.notice.set({ kind: 'error', text: 'A tecla falhou.' });
        await render();
        expect(line()?.textContent).toContain('A tecla falhou.');
      });
    });

    it('Esc closes the open panel', async () => {
      await openApps();
      dialogs()[0].dispatchEvent(new Event('cancel', { cancelable: true }));
      await render();
      expect(dialogs()).toHaveLength(0);
    });

    describe('with the exit animation on', () => {
      const tick = async (ms = 0) => {
        fixture.detectChanges();
        await vi.advanceTimersByTimeAsync(ms);
        fixture.detectChanges();
      };

      beforeEach(() => {
        // O jsdom não tem `matchMedia`: com ele dizendo "movimento permitido" o painel espera a saída (até 300 ms).
        Object.defineProperty(window, 'matchMedia', {
          value: () => ({ matches: false }),
          configurable: true,
        });
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      });

      afterEach(() => {
        vi.useRealTimers();
        Reflect.deleteProperty(window, 'matchMedia');
      });

      it('closing the panel lets it finish its exit before it leaves the screen', async () => {
        menuButton().click();
        await tick();
        menuRow('Apps da TV').click();
        // O menu termina a saída antes de o painel dos apps abrir: nunca dois modais ao mesmo tempo.
        await tick();
        expect(dialogs()).toHaveLength(1);
        expect(dialogs()[0].classList.contains('leaving')).toBe(true);
        await tick(300);
        await tick();
        expect(root.querySelector('app-tv-menu')).toBeNull();
        expect(dialogs()).toHaveLength(1);
        expect(root.querySelector('app-tv-apps-modal')).not.toBeNull();
        root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click();
        await tick();
        // A saída está rolando: o painel ainda está na tela, marcado como saindo.
        expect(dialogs()).toHaveLength(1);
        expect(dialogs()[0].classList.contains('leaving')).toBe(true);

        await tick(300);
        expect(dialogs()).toHaveLength(0);
      });

      describe('an action of the menu that runs on the TV', () => {
        const withSettings = [
          'tv.remote',
          'tv.kind.android',
          'tv.adb',
          'tv.settings.open.v1',
          'tv.key.INPUT',
        ];

        beforeEach(async () => {
          TestBed.inject(TvSelection).setTvs([
            makeTv('tcl', { isDefault: true, capabilities: withSettings }),
          ]);
          fixture.detectChanges();
        });

        it('only runs when the menu has finished leaving, never at the tap', async () => {
          menuButton().click();
          await tick();
          menuRow('Wi-Fi da TV').click();
          await tick();
          // A saída está rolando: o menu ainda está na tela e nada foi pedido à TV.
          expect(dialogs()).toHaveLength(1);
          expect(dialogs()[0].classList.contains('leaving')).toBe(true);
          expect(store.openSettings).not.toHaveBeenCalled();

          await tick(300);
          await tick();
          expect(root.querySelector('app-tv-menu')).toBeNull();
          expect(store.openSettings).toHaveBeenCalledTimes(1);
          expect(store.openSettings).toHaveBeenCalledWith('WIFI');
        });

        it('a permission lost while the menu leaves cancels the action: the admin without control runs nothing', async () => {
          menuButton().click();
          await tick();
          menuRow('Wi-Fi da TV').click();
          await tick();
          expect(store.openSettings).not.toHaveBeenCalled();

          // Segue com o menu (pode abrir apps), mas perdeu o controle durante a saída.
          const user = TestBed.inject(SessionState).user()!;
          TestBed.inject(SessionState).setUser({
            ...user,
            role: 'guest',
            permissions: ['module:tv', 'tv:launch'],
          });
          await tick(300);
          await tick();
          expect(root.querySelector('app-tv-menu')).toBeNull();
          expect(store.openSettings).not.toHaveBeenCalled();
        });

        it('a panel is not opened either when the permission goes away during the exit', async () => {
          menuButton().click();
          await tick();
          menuRow('Personalizar').click();
          await tick();
          const user = TestBed.inject(SessionState).user()!;
          TestBed.inject(SessionState).setUser({
            ...user,
            role: 'guest',
            permissions: ['module:tv', 'tv:launch'],
          });
          await tick(300);
          await tick();
          await tick(300);
          expect(customizeSheet()).toBeNull();
          expect(root.querySelector('app-tv-customize-sheet')).toBeNull();
        });

        it('a choice left behind by a menu that vanished never fires at a later close', async () => {
          menuButton().click();
          await tick();
          menuRow('Wi-Fi da TV').click();
          await tick();
          expect(store.openSettings).not.toHaveBeenCalled();

          // A conta perde o menu no meio da saída: ele some sem emitir `closed`.
          const user = TestBed.inject(SessionState).user()!;
          TestBed.inject(SessionState).setUser({
            ...user,
            role: 'guest',
            permissions: ['module:tv'],
          });
          await tick(300);
          await tick();
          expect(root.querySelector('app-tv-menu')).toBeNull();
          expect(store.openSettings).not.toHaveBeenCalled();

          // A conta volta, o menu abre de novo e é fechado por Esc: nada do toque antigo acontece.
          TestBed.inject(SessionState).setUser(user);
          await tick();
          menuButton().click();
          await tick();
          dialogs()[0].dispatchEvent(new Event('cancel', { cancelable: true }));
          await tick(300);
          await tick();
          expect(root.querySelector('app-tv-menu')).toBeNull();
          expect(store.openSettings).not.toHaveBeenCalled();
        });
      });
    });
  });
});

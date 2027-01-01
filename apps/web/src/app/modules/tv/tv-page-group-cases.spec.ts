import { TestBed } from '@angular/core/testing';
import { SessionState } from '../../core/session/session-state';
import { TvInputs } from './data/tv-inputs';
import { TvSelection } from './data/tv-selection';
import { TvPage } from './tv-page';
import { mountTvPage, resetTvPage, tvPageActions } from './tv-page-group-cases-kit';
import { FakeTvStore, makeTv } from './tv-test-kit';

describe('TvPage', () => {
  let store: FakeTvStore;
  let fixture: ReturnType<typeof TestBed.createComponent<TvPage>>;
  let root: HTMLElement;

  const { render, dialogs, menuButton, menuRow, openApps, chooseOnTv, customizeSheet } =
    tvPageActions(() => ({ fixture, root }));

  beforeEach(async () => {
    ({ store, fixture, root } = await mountTvPage());
  });

  afterEach(resetTvPage);

  describe('menu', () => {
    const openMenu = async () => {
      menuButton().click();
      await render();
    };

    it('shows "Para todos" and "Gerenciar TVs" to the owner only, never to a guest', async () => {
      await openMenu();
      expect(root.querySelector('app-tv-menu')?.textContent).toContain('Para todos');
      expect(root.querySelector('app-tv-menu')?.textContent).toContain('Gerenciar TVs');
      const user = TestBed.inject(SessionState).user()!;
      TestBed.inject(SessionState).setUser({
        ...user,
        role: 'guest',
        permissions: ['module:tv', 'tv:control', 'tv:launch'],
      });
      await render();
      const menu = root.querySelector('app-tv-menu');
      if (!menu) {
        menuButton().click();
        await render();
      }
      const text = root.querySelector('app-tv-menu')?.textContent ?? '';
      expect(root.querySelector('app-tv-menu')).not.toBeNull();
      expect(text).not.toContain('Para todos');
      expect(text).not.toContain('Gerenciar TVs');
    });

    it('offers TV Livre only to the owner when the selected TV declares the capability', async () => {
      const selection = TestBed.inject(TvSelection);
      selection.setTvs([
        makeTv('tcl', { isDefault: true, capabilities: ['tv.remote', 'tv.livre.v1'] }),
      ]);
      await openMenu();
      expect(root.querySelector('app-tv-menu a[href="/tv/livre"]')?.textContent).toContain(
        'TV Livre',
      );
      selection.setTvs([makeTv('outra', { isDefault: true })]);
      await render();
      expect(root.querySelector('app-tv-menu a[href="/tv/livre"]')).toBeNull();
    });

    describe('actions on the TV itself', () => {
      const withSettings = [
        'tv.remote',
        'tv.kind.android',
        'tv.adb',
        'tv.settings.open.v1',
        'tv.key.INPUT',
      ];

      it('opens the network screen only after the tap, with the menu already closed', async () => {
        TestBed.inject(TvSelection).setTvs([
          makeTv('tcl', { isDefault: true, capabilities: withSettings }),
        ]);
        await render();
        expect(store.openSettings).not.toHaveBeenCalled();
        await chooseOnTv('Wi-Fi da TV');
        expect(store.openSettings).toHaveBeenCalledTimes(1);
        expect(store.openSettings).toHaveBeenCalledWith('WIFI');
        expect(root.querySelector('app-tv-menu')).toBeNull();
      });

      it('opens the settings screen and the inputs of the TV from the keys of the remote', async () => {
        TestBed.inject(TvSelection).setTvs([
          makeTv('tcl', { isDefault: true, capabilities: withSettings }),
        ]);
        await render();
        root.querySelector<HTMLButtonElement>('.round.settings')!.click();
        expect(store.openSettings).toHaveBeenLastCalledWith('SETTINGS');
        root.querySelector<HTMLButtonElement>('app-tv-input-button button')!.click();
        expect(store.sendKey).toHaveBeenCalledWith('INPUT');
        expect(store.openSettings).toHaveBeenCalledTimes(1);
      });

      it('opens the sheet of the inputs where the agent reads them', async () => {
        const list = vi.spyOn(TestBed.inject(TvInputs), 'list').mockResolvedValue({
          inputs: [{ id: 'HW1', kind: 'hdmi', number: 1, name: null }],
          current: null,
        });
        const select = vi.spyOn(TestBed.inject(TvInputs), 'select').mockResolvedValue();
        TestBed.inject(TvSelection).setTvs([
          makeTv('tcl', { isDefault: true, capabilities: [...withSettings, 'tv.inputs.v1'] }),
        ]);
        await render();
        const button = root.querySelector<HTMLButtonElement>(
          '.aux-row app-tv-input-button button',
        )!;
        expect(button.textContent?.trim()).toBe('Entradas');
        button.click();
        await render();
        const sheet = () => root.querySelector('app-tv-input-sheet');
        expect(sheet()?.textContent).toContain('HDMI 1');
        expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Entradas da TV');
        sheet()!.querySelector<HTMLButtonElement>('.ui-row')!.click();
        await render();
        await render();
        expect(select).toHaveBeenCalledWith('HW1');
        expect(sheet()).toBeNull();

        button.click();
        await render();
        expect(sheet()).not.toBeNull();
        expect(list).toHaveBeenCalledTimes(2);
        expect(store.sendKey).not.toHaveBeenCalled();
      });

      it('keeps the key for an older agent, and the button says that it opens the menu of the TV', async () => {
        TestBed.inject(TvSelection).setTvs([
          makeTv('tcl', { isDefault: true, capabilities: withSettings }),
        ]);
        await render();
        const button = root.querySelector<HTMLButtonElement>('app-tv-input-button button')!;
        expect(button.textContent?.trim()).toBe('Entradas');
        expect(button.getAttribute('aria-label')).toBe('Entradas: abrir o menu da TV');
        expect(button.title).toBe('Entradas: abrir o menu da TV');
        button.click();
        await render();
        expect(store.sendKey).toHaveBeenCalledWith('INPUT');
        expect(root.querySelector('app-tv-input-sheet')).toBeNull();
      });

      it('leaves the network and settings rows out for a TV whose agent does not declare them', async () => {
        TestBed.inject(TvSelection).setTvs([
          makeTv('samsung', {
            isDefault: true,
            kind: 'samsung',
            capabilities: ['tv.remote', 'tv.kind.samsung'],
          }),
        ]);
        await openMenu();
        const titles = [
          ...root.querySelectorAll('app-tv-menu .ui-row-title, app-tv-menu .tile'),
        ].map((title) => title.textContent?.trim());
        expect(titles).not.toContain('Wi-Fi da TV');
        expect(titles).not.toContain('Configurações da TV');
        // Sem a tecla `INPUT` declarada, nem Entradas.
        expect(titles).not.toContain('Entradas');
        // Os dois guias moram atrás da linha Ajuda, que abre a folha; nada de rolar atrás deles no menu.
        expect(titles).toContain('Ajuda');
        expect(root.querySelector('app-tv-menu a[href="/tv/internet"]')).toBeNull();
      });
    });

    it('starts closed and opens as a panel named "Mais opções", with the same gestures as the other panels', async () => {
      expect(root.querySelector('app-tv-menu')).toBeNull();
      await openMenu();
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Mais opções');
      expect(root.querySelector('app-tv-panel .grab')).not.toBeNull();
      expect(
        [...root.querySelectorAll('app-tv-menu .ui-row-title, app-tv-menu .tile span')].map((el) =>
          el.textContent?.trim(),
        ),
      ).toEqual([
        'Apps da TV',
        'Mais botões',
        'Personalizar',
        'Limpar',
        'Gerenciar TVs',
        'Conectar nova TV',
        'Ajuda',
      ]);
    });

    it('opens the help sheet from its row, with the guides of the account, one modal at a time', async () => {
      const dots = menuButton();
      dots.focus();
      await openMenu();
      menuRow('Ajuda').click();
      await render();
      await render();
      expect(root.querySelector('app-tv-menu')).toBeNull();
      expect(dialogs()).toHaveLength(1);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Ajuda');
      expect(
        [...root.querySelectorAll('app-tv-help .ui-row-title')].map((el) => el.textContent?.trim()),
      ).toEqual(['Se a Internet Cair', 'Ajuda para Configurar']);
      expect(root.querySelector('app-tv-help a[href="/tv/internet"]')).not.toBeNull();
      expect(root.querySelector('app-tv-help a[href="/tv/configurar"]')).not.toBeNull();
      root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click();
      await render();
      expect(dialogs()).toHaveLength(0);
      expect(document.activeElement).toBe(dots);
    });

    describe('cleaning the TV', () => {
      const sheet = () => root.querySelector('app-tv-cleanup-sheet dialog');
      const sheetButton = (name: string) =>
        [...root.querySelectorAll<HTMLButtonElement>('app-tv-cleanup-sheet button')].find(
          (b) => b.textContent?.trim() === name,
        )!;

      it('opens the confirmation only after the menu left, and asks for nothing before the confirmation', async () => {
        await chooseOnTv('Limpar');
        expect(root.querySelector('app-tv-menu')).toBeNull();
        expect(sheet()?.hasAttribute('open')).toBe(true);
        expect(root.querySelector('app-tv-cleanup-sheet h2')?.textContent).toBe('Limpar a TV?');
        expect(store.cleanup).not.toHaveBeenCalled();
        sheetButton('Limpar').click();
        await render();
        expect(store.cleanup).toHaveBeenCalledTimes(1);
        expect(sheet()).toBeNull();
      });

      it('Cancelar asks for nothing and gives the focus back to the three dots', async () => {
        const dots = menuButton();
        dots.focus();
        await chooseOnTv('Limpar');
        sheetButton('Cancelar').click();
        await render();
        await render();
        expect(sheet()).toBeNull();
        expect(store.cleanup).not.toHaveBeenCalled();
        expect(document.activeElement).toBe(dots);
      });

      it('does not open with the agent out of reach: the row is dimmed and the menu stays', async () => {
        store.canSend.set(false);
        await render();
        menuButton().click();
        await render();
        menuRow('Limpar').click();
        await render();
        expect(root.querySelector('app-tv-menu')).not.toBeNull();
        expect(sheet()).toBeNull();
      });

      it('is not in the Apps panel any more', async () => {
        await openApps();
        expect(root.querySelector('app-tv-apps-modal .clean')).toBeNull();
        expect(root.querySelector('app-tv-apps-modal [aria-label="Limpar a TV"]')).toBeNull();
      });
    });

    it('closes with Esc and with its own close button, and gives the focus back to the three dots', async () => {
      const dots = menuButton();
      for (const close of [
        () => dialogs()[0].dispatchEvent(new Event('cancel', { cancelable: true })),
        () => root.querySelector<HTMLButtonElement>('app-tv-panel .x')!.click(),
      ]) {
        dots.focus();
        await openMenu();
        close();
        await render();
        expect(dialogs()).toHaveLength(0);
        expect(document.activeElement).toBe(dots);
      }
    });

    it('opens Personalizar from its row, one modal at a time, and the focus comes back to the three dots', async () => {
      const dots = menuButton();
      dots.focus();
      await openMenu();
      menuRow('Personalizar').click();
      await render();
      await render();
      expect(root.querySelector('app-tv-menu')).toBeNull();
      expect(customizeSheet()).not.toBeNull();
      root.querySelector<HTMLButtonElement>('app-tv-customize-sheet .footer .primary')!.click();
      await render();
      await render();
      expect(customizeSheet()).toBeNull();
      expect(document.activeElement).toBe(dots);
    });

    it('is there even without the agent, because nothing in it sends a command', async () => {
      store.canSend.set(false);
      await render();
      expect(menuButton().disabled).toBe(false);
      await openApps();
      expect(dialogs()).toHaveLength(1);
      expect(root.querySelector('app-tv-panel h2')?.textContent).toBe('Apps da TV');
    });
  });
});

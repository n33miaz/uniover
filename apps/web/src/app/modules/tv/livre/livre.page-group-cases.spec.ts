import { makeShortcut } from '../tv-test-kit';
import { setupLivrePage, view } from './livre.page-group-cases-kit';

describe('LivrePage', () => {
  const page = setupLivrePage();
  const { api, tvApi, q, qa, button, open, change } = page;
  let el: HTMLElement;

  async function render(): Promise<void> {
    ({ el } = await page.render());
  }

  describe('Home da TV', () => {
    it('draws the preview with the clock, the date and the apps that will show, and no system name', async () => {
      await render();
      const preview = q('app-livre-preview');
      expect(preview.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(
        'Pré-visualização da Home da TV',
      );
      expect(preview.querySelector('.time')?.textContent).toBe('21:05');
      expect(preview.querySelector('.date')?.textContent).toBe('sábado, 31 de outubro');
      // Sem escolha: todos os que não são de fábrica, por nome (a fileira também traz o círculo de Configurações).
      expect(Array.from(preview.querySelectorAll('.name')).map((name) => name.textContent)).toEqual(
        ['Alfa', 'Beta', 'Gama'],
      );
      expect(preview.textContent).not.toContain('UniOver');
      expect(preview.querySelectorAll('app-tv-app-icon')).toHaveLength(3);
    });

    it('draws the network and inputs circles and the system name when the screen offers them', async () => {
      api.get.mockResolvedValue(view({ installed: true, extended: true, launcherLevel: 2 }));
      await render();

      for (const tabName of [null, 'Fundo']) {
        if (tabName) await open(tabName);
        const preview = q('app-livre-preview');
        expect(preview.querySelector('.tile.network')).not.toBeNull();
        expect(preview.querySelector('.tile.inputs')).not.toBeNull();
        expect(preview.textContent).toContain('UniOver');
      }
    });

    it('lists every installed app, with the factory ones folded away and off', async () => {
      await render();
      const names = qa('.app .name').map((name) => name.textContent);
      expect(names).toEqual(['Alfa', 'Beta', 'Gama']);
      const fold = q<HTMLButtonElement>('.fold');
      expect(fold.getAttribute('aria-expanded')).toBe('false');
      expect(fold.textContent).toContain('De Fábrica');
      fold.click();
      await change();
      expect(qa('#livre-factory .name').map((name) => name.textContent)).toEqual(['Fábrica']);
      const factorySwitch = q<HTMLInputElement>('#livre-factory input[role="switch"]');
      expect(factorySwitch.checked).toBe(false);
    });

    it('chooses apps in order and lets the person move them with accessible buttons', async () => {
      await render();
      const toggle = (label: string) =>
        q<HTMLInputElement>(`input[aria-label="Mostrar ${label} na Home"]`);
      toggle('Gama').click();
      await change();
      toggle('Alfa').click();
      await change();
      expect(
        qa('.app .name')
          .slice(0, 2)
          .map((n) => n.textContent),
      ).toEqual(['Gama', 'Alfa']);
      expect(
        Array.from(q('app-livre-preview').querySelectorAll('.name')).map((n) => n.textContent),
      ).toEqual(['Gama', 'Alfa']);

      q<HTMLButtonElement>('button[aria-label="Subir Alfa"]').click();
      await change();
      expect(
        qa('.app .name')
          .slice(0, 2)
          .map((n) => n.textContent),
      ).toEqual(['Alfa', 'Gama']);
      expect(q<HTMLButtonElement>('button[aria-label="Subir Alfa"]').disabled).toBe(true);
      expect(q<HTMLButtonElement>('button[aria-label="Descer Gama"]').disabled).toBe(true);
      q<HTMLButtonElement>('button[aria-label="Descer Alfa"]').click();
      await change();
      expect(
        qa('.app .name')
          .slice(0, 2)
          .map((n) => n.textContent),
      ).toEqual(['Gama', 'Alfa']);
    });

    it('keeps the focus on the next switch when the person gets there before the list is drawn', async () => {
      await render();
      document.body.append(el);
      const toggle = (app: string) =>
        el.querySelector<HTMLInputElement>(`[data-package="com.exemplo.${app}"] .ui-switch`)!;
      toggle('alfa').focus();
      toggle('alfa').click();
      toggle('beta').focus();
      await change();
      expect(document.activeElement).toBe(toggle('beta'));

      // Quem não saiu do interruptor segue com ele na linha que mudou de lugar.
      toggle('beta').click();
      await change();
      expect(document.activeElement).toBe(toggle('beta'));
      el.remove();
    });

    it('leaves the focus on the last of two switches turned before the list is drawn', async () => {
      await render();
      document.body.append(el);
      const toggle = (app: string) =>
        el.querySelector<HTMLInputElement>(`[data-package="com.exemplo.${app}"] .ui-switch`)!;
      for (const app of ['alfa', 'beta']) {
        toggle(app).focus();
        toggle(app).click();
      }
      await change();
      expect(document.activeElement).toBe(toggle('beta'));
      el.remove();
    });

    it('offers "Usar os Apps do Controle" only when there are apps in the control, and copies them in order', async () => {
      tvApi.shortcuts.mockResolvedValue([
        makeShortcut(1, { package: 'com.exemplo.gama', tvLabel: 'Gama' }),
        makeShortcut(2, { package: 'com.exemplo.alfa', tvLabel: 'Alfa' }),
        makeShortcut(3, { package: 'com.exemplo.beta', tvLabel: 'Beta', enabled: false }),
      ]);
      await render();
      expect(button('Usar os Apps do Controle')!.disabled).toBe(false);
      button('Usar os Apps do Controle')!.click();
      await change();
      expect(
        qa('.app .name')
          .slice(0, 2)
          .map((name) => name.textContent),
      ).toEqual(['Gama', 'Alfa']);
      // Já são os do controle: nada mais a copiar, e a barra pede para aplicar (ou descartar).
      expect(button('Usar os Apps do Controle')!.disabled).toBe(true);
      expect(button('Aplicar na TV')).toBeDefined();
    });

    it('does not offer it while no app is pinned in the control', async () => {
      tvApi.shortcuts.mockResolvedValue([
        makeShortcut(1, { package: 'com.exemplo.alfa', tvLabel: 'Alfa', enabled: false }),
      ]);
      await render();
      expect(button('Usar os Apps do Controle')).toBeUndefined();
    });

    it('sends the chosen apps in order when applying', async () => {
      api.get.mockResolvedValue(view({ installed: true }));
      await render();
      q<HTMLInputElement>('input[aria-label="Mostrar Beta na Home"]').click();
      await change();
      api.saveConfig.mockResolvedValue(view());
      api.apply.mockResolvedValue(view());
      button('Aplicar na TV')!.click();
      await change();
      expect(api.saveConfig.mock.calls[0][0].apps).toEqual({
        mode: 'listed',
        items: ['com.exemplo.beta'],
        hidden: [],
        showFactory: false,
      });
    });
  });
});

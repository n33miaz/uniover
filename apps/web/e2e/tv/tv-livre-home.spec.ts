import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import {
  tv,
  livre,
  setupTvLivre,
  tabs,
  button,
  preview,
  previewNames,
  applyBar,
  openLivre,
  box,
} from './tv-livre-helpers';

setupTvLivre();

test.describe('Home da TV', () => {
  test('mostra a pré-visualização fiel ao launcher: relógio e fileira de círculos centralizados', async ({
    page,
  }) => {
    await openLivre(page);
    const frame = preview(page).locator('.frame');
    const frameBox = await box(frame);
    expect(frameBox.width / frameBox.height).toBeCloseTo(16 / 9, 1);

    await expect(preview(page).locator('.time')).toHaveText(/^\d{2}:\d{2}$/);
    await expect(preview(page).locator('.date')).not.toBeEmpty();
    // Sem escolha, a Home mostra os apps que não são de fábrica, por nome.
    await expect(previewNames(page)).toHaveText(['Cinema', 'Filmes', 'Jogos', 'Música']);
    await expect(preview(page)).not.toContainText('UniOver');

    // Os círculos são redondos (largura = altura, raio de 50%), e o relógio e a fileira ficam no eixo da tela.
    const icons = preview(page).locator('app-tv-app-icon');
    await expect(icons).toHaveCount(4);
    for (const icon of await icons.all()) {
      const size = await box(icon);
      expect(size.width).toBeCloseTo(size.height, 0);
      expect(await icon.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('50%');
    }
    const center = frameBox.x + frameBox.width / 2;
    const time = await box(preview(page).locator('.time'));
    expect(time.x + time.width / 2).toBeCloseTo(center, 0);
    const row = await box(preview(page).locator('.row'));
    expect(row.x + row.width / 2).toBeCloseTo(center, 0);
    await expectNoHorizontalScroll(page);
  });

  test('lista qualquer app instalado, com os de fábrica recolhidos e desligados', async ({
    page,
  }) => {
    await openLivre(page);
    const names = page.locator('.app .name');
    await expect(names).toHaveText(['Cinema', 'Filmes', 'Jogos', 'Música']);
    const fold = page.getByRole('button', { name: /De Fábrica/ });
    await expect(fold).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#livre-factory')).toHaveCount(0);
    await fold.click();
    await expect(page.locator('#livre-factory .name')).toHaveText(['Musica', 'Player']);
    for (const toggle of await page.locator('#livre-factory input[role="switch"]').all()) {
      await expect(toggle).not.toBeChecked();
    }
  });

  test('escolhe e ordena os apps, e "Aplicar na TV" guarda a configuração e depois aplica', async ({
    page,
  }) => {
    await openLivre(page);
    await page.getByRole('switch', { name: 'Mostrar Música na Home' }).check();
    await page.getByRole('switch', { name: 'Mostrar Filmes na Home' }).check();
    await expect(previewNames(page)).toHaveText(['Música', 'Filmes']);

    await button(page, 'Subir Filmes').click();
    await expect(previewNames(page)).toHaveText(['Filmes', 'Música']);
    await expect(button(page, 'Subir Filmes')).toBeDisabled();
    await expect(button(page, 'Descer Música')).toBeDisabled();

    await button(applyBar(page), 'Aplicar na TV').click();
    await expect(applyBar(page).getByRole('status')).toHaveText('Aplicado na TV.');

    expect(livre.to('PUT', '/config')).toHaveLength(1);
    expect(livre.to('PUT', '/config')[0].body).toMatchObject({
      apps: {
        mode: 'listed',
        items: ['exemplo.pacote.app1', 'exemplo.pacote.app2'],
        hidden: [],
        showFactory: false,
      },
      wallpaper: { type: 'gradient' },
    });
    expect(livre.to('POST', '/apply')).toHaveLength(1);
    // Guarda primeiro, aplica depois.
    const order = livre.requests.map((r) => `${r.method} ${r.path}`);
    expect(order.indexOf('PUT /config')).toBeLessThan(order.indexOf('POST /apply'));
    // Aplicado: não sobra o que levar à TV, e a barra fica só com o resultado.
    await expect(button(applyBar(page), 'Aplicar na TV')).toHaveCount(0);
  });

  test('o foco segue o app que muda de lugar', async ({ page }) => {
    await openLivre(page);
    for (const name of ['Música', 'Filmes', 'Jogos']) {
      const toggle = page.getByRole('switch', { name: `Mostrar ${name} na Home` });
      await toggle.focus();
      await page.keyboard.press('Space');
      await expect(toggle).toBeChecked();
      await expect(toggle).toBeFocused();
    }
    await button(page, 'Subir Jogos').focus();
    await page.keyboard.press('Enter');
    await expect(previewNames(page).first()).toHaveText('Música');
    await expect(button(page, 'Subir Jogos')).toBeFocused();
    await page.keyboard.press('Enter');
    // No alto da lista a seta de subir se desliga: o foco fica na de descer, da mesma linha.
    await expect(button(page, 'Subir Jogos')).toBeDisabled();
    await expect(button(page, 'Descer Jogos')).toBeFocused();
  });

  test('a barra Aplicar na TV só aparece com mudança, e Descartar a tira', async ({ page }) => {
    await openLivre(page);
    await expect(applyBar(page)).toHaveCount(0);
    await page.getByRole('switch', { name: 'Mostrar Música na Home' }).check();
    await expect(button(applyBar(page), 'Aplicar na TV')).toBeVisible();
    await expect(previewNames(page)).toHaveText(['Música']);
    await button(applyBar(page), 'Descartar').click();
    await expect(applyBar(page)).toHaveCount(0);
    await expect(page.getByRole('switch', { name: 'Mostrar Música na Home' })).not.toBeChecked();
    expect(livre.to('PUT', '/config')).toHaveLength(0);
    // Mudar de volta à mão também apaga a mudança.
    await page.getByRole('switch', { name: 'Mostrar Música na Home' }).check();
    await page.getByRole('switch', { name: 'Mostrar Música na Home' }).uncheck();
    await expect(applyBar(page)).toHaveCount(0);
  });

  test('"Usar os Apps do Controle" copia a ordem do controle para a Home, para conferir e aplicar', async ({
    page,
  }) => {
    // O controle tem Filmes, Música e Jogos; a pessoa tira Música dele.
    tv.shortcuts[1].enabled = false;
    await openLivre(page);
    await button(page, 'Usar os Apps do Controle').click();
    await expect(previewNames(page)).toHaveText(['Filmes', 'Jogos']);
    await expect(button(page, 'Usar os Apps do Controle')).toBeDisabled();
    expect(livre.to('PUT', '/config')).toHaveLength(0);
    await button(applyBar(page), 'Aplicar na TV').click();
    await expect(applyBar(page).getByRole('status')).toHaveText('Aplicado na TV.');
    expect(livre.to('PUT', '/config')[0].body).toMatchObject({
      apps: { mode: 'listed', items: ['exemplo.pacote.app1', 'exemplo.pacote.app3'] },
    });
    // Aplicado: a barra deixa só o resultado, sem botão para aplicar o que já foi aplicado.
    await expect(button(applyBar(page), 'Aplicar na TV')).toHaveCount(0);
  });

  test('sem nenhum app escolhido manda "all" com a fábrica oculta', async ({ page }) => {
    await openLivre(page, 'Fundo');
    await page.getByRole('button', { name: 'Cores Oceano' }).click();
    await button(applyBar(page), 'Aplicar na TV').click();
    await expect(applyBar(page).getByRole('status')).toHaveText('Aplicado na TV.');
    expect(livre.to('PUT', '/config')[0].body).toMatchObject({
      apps: { mode: 'all', items: [], showFactory: false },
    });
  });

  test('um app de fábrica só entra na Home quando a pessoa o escolhe', async ({ page }) => {
    await openLivre(page);
    await page.getByRole('button', { name: /De Fábrica/ }).click();
    await page.getByRole('switch', { name: 'Mostrar Player na Home' }).check();
    await expect(previewNames(page)).toHaveText(['Player']);
  });

  test('mostra o esqueleto enquanto o estado não chega', async ({ page }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    await page.route(/\/api\/v1\/tv\/livre$/, async (route) => {
      await gate;
      await route.fallback();
    });
    await page.goto('/tv/livre');
    await expect(page.getByRole('heading', { level: 1, name: 'TV Livre' })).toBeVisible();
    await expect(page.locator('app-loading-frame')).toBeAttached();
    await expect(tabs(page)).toHaveCount(0);
    release();
    await expect(tabs(page)).toBeVisible();
    await expect(page.locator('app-loading-frame')).toHaveCount(0);
  });
});

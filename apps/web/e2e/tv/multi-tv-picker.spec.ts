import { Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { MockTv } from './tv-mock';
import { TV_LIST_URL } from '../tv-list-url';
import {
  CASA,
  RAPHAEL,
  ALONE,
  useMultiTvSetup,
  serve,
  openTv,
  shoot,
  expectSound,
  switcherButton,
  switchDialog,
} from './multi-tv-setup';

useMultiTvSetup();

test.describe('duas TVs', () => {
  test('o título vira o seletor, e a folha lista as TVs com o estado e a TV em uso', async ({
    page,
  }, info) => {
    serve([CASA, { ...RAPHAEL, online: false }]);
    await openTv(page, 'Casa');
    const title = switcherButton(page);
    await expect(title).toHaveAccessibleName('Casa, trocar de TV');
    await expect(title.locator('.chevron')).toBeVisible();
    await expectNoHorizontalScroll(page);
    await shoot(page, 'seletor-fechado', info.project.name);

    await title.click();
    const dialog = switchDialog(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('button.ui-row')).toHaveCount(1);
    await expect(dialog.getByRole('button', { name: /Casa/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    // TVs that cannot be used now are hidden, not greyed out.
    await expect(dialog.getByRole('button', { name: /Raphael/ })).toHaveCount(0);
    await settle(page);
    await shoot(page, 'seletor-aberto', info.project.name);
    await expectSound(page);
  });

  test('o seletor não mostra o azul padrão do navegador: sem realce de toque, anel próprio no teclado, hover só com mouse', async ({
    page,
  }) => {
    serve([CASA, RAPHAEL]);
    await openTv(page, 'Casa');
    await switcherButton(page).click();
    const dialog = switchDialog(page);
    await expect(dialog).toBeVisible();
    await settle(page);

    const highlights = await dialog
      .locator('button')
      .evaluateAll((buttons) =>
        buttons.map((button) =>
          getComputedStyle(button).getPropertyValue('-webkit-tap-highlight-color'),
        ),
      );
    // Chromium reports a transparent colour as rgba(0, 0, 0, 0); the engines without the property report nothing.
    for (const value of highlights)
      expect(['', 'rgba(0, 0, 0, 0)', 'transparent']).toContain(value);

    // Reached by the keyboard, the row shows the project's own ring, not the browser's default blue.
    const row = dialog.getByRole('button', { name: /Raphael/ });
    await row.focus();
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Tab');
    const ring = await row.evaluate((el) => getComputedStyle(el).outlineStyle);
    expect(ring).not.toBe('none');
    const color = await row.evaluate((el) => getComputedStyle(el).outlineColor);
    expect(color).not.toBe('rgb(0, 95, 204)');

    // Every hover rule of the picker sits under (hover: hover), so touch screens never stick on a hover look.
    // The remote's own `.round` and `.pill` controls belong to another screen and are checked there.
    const loose = await page.evaluate(() => {
      const found: string[] = [];
      const walk = (rules: CSSRuleList, guarded: boolean) => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSMediaRule) {
            walk(rule.cssRules, guarded || rule.conditionText.includes('hover: hover'));
          } else if (rule instanceof CSSStyleRule) {
            if (
              !guarded &&
              rule.selectorText.includes(':hover') &&
              !/\.(round|pill)\b/.test(rule.selectorText)
            ) {
              found.push(rule.selectorText);
            }
          }
        }
      };
      for (const sheet of Array.from(document.styleSheets)) {
        try {
          walk(sheet.cssRules, false);
        } catch {
          // A sheet from another origin cannot be read; the app ships none.
        }
      }
      return found;
    });
    expect(loose).toEqual([]);
  });

  test('a TV indisponível fica em "Ocultas", com o motivo, e dá para escolhê-la', async ({
    page,
  }, info) => {
    const raphaelOffline = {
      ...RAPHAEL,
      online: false,
      state: {
        ...RAPHAEL.state!,
        power: 'off',
        volume: null,
        connection: 'offline',
        agentOnline: false,
        offlineSince: '2026-10-19T14:02:00Z',
        updatedAt: '2026-10-19T14:02:00Z',
      },
    };
    serve([CASA, raphaelOffline]);
    await openTv(page, 'Casa');
    await switcherButton(page).click();
    const dialog = switchDialog(page);
    const toggle = dialog.getByRole('button', { name: /Ocultas \(1\)/ });
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    const hidden = dialog.getByRole('button', { name: /Raphael/ });
    await expect(hidden).toBeVisible();
    await expect(hidden).toContainText('PC sem conexão');
    await expect(dialog.getByRole('link', { name: 'Como conectar' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Tentar de novo' })).toHaveCount(0);
    await settle(page);
    await expectSound(page);
    await shoot(page, 'seletor-ocultas', info.project.name);
    if (info.project.name === 'iphone-12') {
      await page.setViewportSize({ width: 1280, height: 800 });
      await shoot(page, 'seletor-ocultas', '1280');
      await page.setViewportSize({ width: 390, height: 664 });
    }

    await hidden.click();
    await expect(dialog).toBeHidden();
    await expect(page.getByRole('heading', { level: 1, name: 'Raphael' })).toBeVisible();
    // Um aviso por vez: a oferta da outra TV pede uma ação e vem antes do estado; o PC desligado continua dito no cabeçalho.
    const offer = page.locator('.tv-notice.shown');
    await expect(offer.locator('.label')).toHaveText('Outra TV Ligada');
    await expect(offer).toContainText('Outra TV está disponível: Casa.');
    await expect(offer.getByRole('button', { name: 'Usar Casa' })).toBeVisible();
    await expect(
      page.getByRole('button', { name: /^Estado do controle: PC Desligado/ }),
    ).toBeVisible();
  });

  test.describe('foco quando a lista renova com atraso', () => {
    const offline = {
      ...RAPHAEL,
      online: false,
      state: {
        ...RAPHAEL.state!,
        power: 'off',
        volume: null,
        connection: 'offline',
        agentOnline: false,
        offlineSince: '2026-10-19T14:02:00Z',
        updatedAt: '2026-10-19T14:02:00Z',
      },
    };

    /** Segura a próxima resposta da lista até `release()`; o servidor passa a servir `after`. */
    async function holdRefresh(page: Page, after: readonly MockTv[]) {
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      await page.route(TV_LIST_URL, async (route) => {
        await gate;
        serve(after);
        await route.fallback();
      });
      return release;
    }

    test('a última TV oculta que volta mantém o foco, com as animações ligadas', async ({
      page,
    }) => {
      serve([CASA, offline]);
      await openTv(page, 'Casa');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const release = await holdRefresh(page, [CASA, RAPHAEL]);
      await switcherButton(page).click();
      const dialog = switchDialog(page);
      await dialog.getByRole('button', { name: /Ocultas \(1\)/ }).click();
      await dialog.getByRole('button', { name: /Raphael/ }).focus();
      release();
      await expect(dialog.locator('button.ui-row[data-tv-id]')).toHaveCount(2);
      await expect(dialog.locator('.hid-list')).toHaveCount(0);
      await expect(dialog.locator('button.ui-row:focus')).toContainText('Raphael');
    });

    test('o botão Fechar mantém o foco quando a lista chega', async ({ page }) => {
      serve([CASA, offline]);
      await openTv(page, 'Casa');
      const release = await holdRefresh(page, [CASA, offline]);
      await switcherButton(page).click();
      const dialog = switchDialog(page);
      await dialog.getByRole('button', { name: /Casa/ }).focus();
      const close = dialog.locator('button.x');
      await close.focus();
      const refreshed = page.waitForResponse(TV_LIST_URL);
      release();
      await refreshed;
      // Two frames: the response has been handled and the list re-rendered.
      await page.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      await expect(dialog.getByRole('button', { name: /Ocultas \(1\)/ })).toBeVisible();
      await expect(close).toBeFocused();
    });

    test('o botão Ocultas não deixa o foco cair quando a última TV oculta volta, com as animações ligadas', async ({
      page,
    }) => {
      serve([CASA, offline]);
      await openTv(page, 'Casa');
      await page.emulateMedia({ reducedMotion: 'no-preference' });
      const release = await holdRefresh(page, [CASA, RAPHAEL]);
      await switcherButton(page).click();
      const dialog = switchDialog(page);
      const toggle = dialog.getByRole('button', { name: /Ocultas \(1\)/ });
      await toggle.click();
      await toggle.focus();
      release();
      await expect(dialog.locator('button.ui-row[data-tv-id]')).toHaveCount(2);
      await expect(dialog.locator('.hid')).toHaveCount(0);
      await expect(dialog.locator('.ui-btn.add')).toBeFocused();
    });
  });

  test('a TV em uso continua na lista mesmo desligada', async ({ page }) => {
    serve([{ ...CASA, online: false }, RAPHAEL]);
    await openTv(page, 'Casa');
    await switcherButton(page).click();
    const dialog = switchDialog(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Casa/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
    await expect(dialog.getByRole('button', { name: /Raphael/ })).toBeVisible();
  });

  test('a seta do seletor não desloca o título: o texto fica no centro real da tela, com a seta solta ao lado', async ({
    page,
  }) => {
    serve([CASA, RAPHAEL]);
    await openTv(page, 'Casa');
    const title = switcherButton(page);
    const chevron = title.locator('.chevron');
    await expect(chevron).toBeVisible();
    // A seta sai do fluxo (posição absoluta): é por isso que o texto não se mexe.
    await expect(chevron).toHaveCSS('position', 'absolute');
    const viewport = page.viewportSize()!.width;
    const text = (await title.locator('.title-text').boundingBox())!;
    expect(
      Math.abs(text.x + text.width / 2 - viewport / 2),
      'o centro do texto é o centro da tela',
    ).toBeLessThanOrEqual(1.5);
    // A seta fica logo ao lado do fim do texto, e na mesma altura dele.
    const arrow = (await chevron.boundingBox())!;
    expect(arrow.x, 'a seta depois do texto').toBeGreaterThanOrEqual(text.x + text.width - 1);
    expect(arrow.x - (text.x + text.width), 'e colada nele').toBeLessThanOrEqual(6);
    expect(Math.abs(arrow.y + arrow.height / 2 - (text.y + text.height / 2))).toBeLessThanOrEqual(
      4,
    );
    // E o mesmo centro de quando o título não é um seletor (uma TV só): a seta não muda nada.
    serve([ALONE]);
    await page.reload();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const alone = (await page.locator('h1 .title-text').boundingBox())!;
    expect(Math.abs(alone.x + alone.width / 2 - viewport / 2)).toBeLessThanOrEqual(1.5);
  });

  test('a folha fecha por Esc e pelo toque fora, e devolve o foco ao título', async ({ page }) => {
    serve([CASA, RAPHAEL]);
    await openTv(page, 'Casa');
    await switcherButton(page).click();
    await expect(switchDialog(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(switchDialog(page)).toBeHidden();
    await expect(switcherButton(page)).toBeFocused();

    await switcherButton(page).click();
    await expect(switchDialog(page)).toBeVisible();
    await page.mouse.click(8, 8);
    await expect(switchDialog(page)).toBeHidden();
  });
});

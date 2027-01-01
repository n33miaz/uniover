import { join } from 'node:path';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle } from '../screens/screen-helpers';
import { livreView } from './livre-mock';
import {
  SHOTS,
  livre,
  setupTvLivre,
  tab,
  openLivre,
  useScheme,
  expectBigTargets,
  box,
} from './tv-livre-helpers';

setupTvLivre();

test.describe('a tela inteira', () => {
  test('as abas se movem pelo teclado', async ({ page }) => {
    await openLivre(page);
    await tab(page, 'Home da TV').focus();
    await page.keyboard.press('ArrowRight');
    await expect(tab(page, 'Fundo')).toHaveAttribute('aria-selected', 'true');
    await expect(tab(page, 'Fundo')).toBeFocused();
    await page.keyboard.press('End');
    await expect(tab(page, 'Instalação')).toBeFocused();
    await page.keyboard.press('Home');
    await expect(tab(page, 'Home da TV')).toBeFocused();
  });

  for (const name of ['Home da TV', 'Fundo', 'Dormir', 'Instalação']) {
    test(`${name}: sem rolagem lateral, alvos de 44 px e sem violação de acessibilidade nos dois temas`, async ({
      page,
    }) => {
      livre.view = livreView({ installed: true, version: '0.1.0' });
      await openLivre(page, name);
      // Os rótulos das abas ficam numa linha só.
      for (const label of ['Home da TV', 'Fundo', 'Dormir', 'Instalação']) {
        const height = (await box(tab(page, label))).height;
        expect(height, label).toBeLessThan(56);
        expect(await tab(page, label).evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
          true,
        );
      }
      await expectNoHorizontalScroll(page);
      await expectBigTargets(page);
      for (const scheme of ['light', 'dark'] as const) {
        await useScheme(page, scheme);
        await expectNoA11yViolations(page);
      }
    });
  }

  test('Fundo com foto: os rótulos escondidos têm alvo de 44 px', async ({ page }) => {
    await openLivre(page, 'Fundo');
    for (const label of await page.locator('label.kind, label.pick').all()) {
      expect((await box(label)).height).toBeGreaterThanOrEqual(43.5);
    }
    await page.locator('label.kind', { hasText: 'Foto' }).click();
    await expect(page.locator('label.pick')).toBeVisible();
    expect((await box(page.locator('label.pick'))).height).toBeGreaterThanOrEqual(43.5);
    await expectBigTargets(page);
    for (const scheme of ['light', 'dark'] as const) {
      await useScheme(page, scheme);
      await expectNoA11yViolations(page);
    }
  });
});

test.describe('prints', () => {
  test.skip(!SHOTS, 'defina TV_LIVRE_SHOTS para gravar os prints');

  test('Home da TV e Fundo, no iPhone 12, tema claro', async ({ page }, info) => {
    test.skip(info.project.name !== 'iphone-12', 'só o iPhone 12');
    livre.view = livreView({ installed: true, version: '0.1.0' });
    await openLivre(page);
    await useScheme(page, 'light');
    await screenshot(page, join(SHOTS!, 'tvlivre-home-da-tv.png'));
    await tab(page, 'Fundo').click();
    await expect(tab(page, 'Fundo')).toHaveAttribute('aria-selected', 'true');
    await settle(page);
    await screenshot(page, join(SHOTS!, 'tvlivre-fundo.png'));
  });
});

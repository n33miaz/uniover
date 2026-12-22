import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';

const SRC = join(__dirname, '../../src');
const styles = readFileSync(join(SRC, 'styles.css'), 'utf8');
const pageStyles = readFileSync(join(SRC, 'app/modules/videos/video-inbox.page.css'), 'utf8');

const MARKUP = `
  <button type="button">before</button>
  <label class="btn-action import-btn">
    <span>Importar exportação do Instagram</span>
    <input type="file" class="ui-visually-hidden" multiple />
  </label>`;

// No current engine lacks :has(), so the older-browser branch is forced on and the :has() rule off.
function withoutHas(css: string): string {
  const fallback = '@supports not selector(:has(*))';
  const primary = '.import-btn:has(:focus-visible)';
  expect(css).toContain(fallback);
  expect(css).toContain(primary);
  return css.replace(fallback, '@media all').replace(primary, '.has-unsupported');
}

async function tabToImport(page: Page, css: string) {
  await page.setContent(`<style>${styles}</style><style>${css}</style>${MARKUP}`);
  await page.locator('button').focus();
  // WebKit only reaches file inputs with Alt+Tab, like Safari without full keyboard access.
  const webkit = page.context().browser()?.browserType().name() === 'webkit';
  await page.keyboard.press(webkit ? 'Alt+Tab' : 'Tab');
  const input = page.locator('input[type=file]');
  await expect(input).toBeFocused();
  return { input, label: page.locator('.import-btn') };
}

async function expectChooser(page: Page): Promise<void> {
  const chooser = page.waitForEvent('filechooser');
  await page.keyboard.press('Space');
  await chooser;
}

test('import button fallback focus ring covers the whole button', async ({ page }, testInfo) => {
  const { input, label } = await tabToImport(page, withoutHas(pageStyles));
  await expect(input).toHaveCSS('outline-style', 'solid');
  const ring = (await input.boundingBox())!;
  const button = (await label.boundingBox())!;
  // The input fills the padding box; the 1px outline offset then clears the 1px border.
  expect(Math.abs(ring.x - button.x - 1)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(ring.y - button.y - 1)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(button.width - ring.width - 2)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(button.height - ring.height - 2)).toBeLessThanOrEqual(0.5);
  await testInfo.attach('fallback-focus', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expectChooser(page);
});

test('import button draws the focus ring on the button where :has() works', async ({ page }) => {
  const { input, label } = await tabToImport(page, pageStyles);
  await expect(label).toHaveCSS('outline-style', 'solid');
  expect((await input.boundingBox())!.width).toBeLessThanOrEqual(1);
  await expectChooser(page);
});

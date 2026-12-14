import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockPcApi } from './pc-mock';

/**
 * Owner's first design rule: no control of the PC remote shows the browser's own blue (tap highlight, focus ring or
 * hover) after a tap, a long press or a keyboard focus, on Android Chrome or iPhone Safari. Keyboard focus shows the app's
 * own green ring instead.
 */
test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockPcApi(context, identity);
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

/** The look of the element right now: what the browser would paint for highlight, outline and background. */
async function look(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const style = getComputedStyle(el);
      // The accent as the browser computes it where the element sits (theme and engine included), to compare like for like.
      const sample = document.createElement('span');
      sample.style.color = 'var(--a-accent)';
      el.parentElement!.append(sample);
      const accent = getComputedStyle(sample).color;
      sample.remove();
      return {
        tap: style.getPropertyValue('-webkit-tap-highlight-color'),
        outlineStyle: style.outlineStyle,
        outlineColor: style.outlineColor,
        accent,
      };
    });
}

const TRANSPARENT = /rgba\(0, 0, 0, 0\)|transparent/;
const CONTROLS = [
  'app-pc-page .head a.circle',
  'app-pc-page .head button.circle.bare',
  'app-pc-page .head button.power',
  'app-pc-bottom-keys [data-key="shortcuts"]',
  'app-pc-bottom-keys [data-key="media"]',
];

/**
 * The tap highlight as the engine reports it. Playwright's desktop WebKit build has no tap highlight and reports an empty
 * value; Chromium (the Android profile) reports the real colour, so the check stays strict there.
 */
function expectNoTapHighlight(tap: string, browserName: string, selector: string): void {
  if (browserName === 'webkit' && tap === '') return;
  expect(tap, selector).toMatch(TRANSPARENT);
}

test('the PC remote never shows the browser blue after a tap, a long press or keyboard focus', async ({
  page,
  browserName,
}) => {
  await page.goto('/pc');
  await expect(page.locator('app-pc-bottom-keys .key').first()).toBeVisible();
  await settle(page);
  const title = (await page.locator('app-pc-page .head .name').boundingBox())!;

  for (const selector of CONTROLS) {
    const control = page.locator(selector).first();
    // Long press without letting go: no highlight, no outline while the finger is down.
    const box = (await control.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    const pressed = await look(page, selector);
    // The finger slides off onto the title before letting go: a press, never a click (no navigation, no sheet).
    await page.mouse.move(title.x + title.width / 2, title.y + title.height / 2);
    await page.mouse.up();
    expectNoTapHighlight(pressed.tap, browserName, selector);
    expect(pressed.outlineStyle, selector).toBe('none');
  }

  // A tap on a bottom key: nothing blue stays on it afterwards.
  await page.locator('app-pc-bottom-keys [data-key="shortcuts"]').tap();
  const sheet = page.getByRole('dialog', { name: 'Atalhos' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  const tapped = await look(page, 'app-pc-bottom-keys [data-key="shortcuts"]');
  expectNoTapHighlight(tapped.tap, browserName, 'shortcuts key');
  expect(tapped.outlineStyle).toBe('none');

  // Keyboard focus: the app's own ring on the round key, never the browser's default.
  await page.locator('app-pc-page .head a.circle').focus();
  await page.keyboard.press('Tab');
  const focused = await look(page, 'app-pc-page .head button.circle.bare');
  expect(focused.outlineStyle).toBe('solid');
  expect(focused.accent).toMatch(/^rgb/);
  expect(focused.outlineColor).toBe(focused.accent);
});

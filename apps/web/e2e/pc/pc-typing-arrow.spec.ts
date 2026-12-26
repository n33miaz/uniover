import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { coverWindow, installFakeKeyboard } from './fake-keyboard';
import { READY, mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

const SCREEN = ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1', 'pc.key.v2', 'pc.text.v2'];
const MONITORS = [1, 2, 3].map((id) => ({ id, primary: id === 1, width: 1920, height: 1080 }));
const ROW_ARROW = 'app-pc-bottom-keys.bottom .toggle';

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = { ...READY, apps: [...READY.apps], system: 'windows', capabilities: SCREEN };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
  await installFakeKeyboard(page);
  await page.addInitScript(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: { readText: () => Promise.resolve('') },
      configurable: true,
    }),
  );
});

async function typeOnScreen(page: Page, covered: number): Promise<void> {
  await page.goto('/pc/tela');
  await expect(page.locator(ROW_ARROW)).toBeVisible({ timeout: 15_000 });
  await injectRtcScreenMonitors(page, MONITORS);
  await injectRtcScreenFrame(page, 1280, 720, 1);
  await expect(page.locator('app-pc-screen-page canvas')).toBeVisible();
  const field = page.getByLabel('Digitar no PC').filter({ visible: true });
  await field.focus();
  await expect(field).toBeFocused();
  await coverWindow(page, covered);
  await page.keyboard.type('Bom dia, segue o relatório de ontem com a planilha nova');
  await settle(page);
  await afterFrames(page, 4);
}

for (const { width, height, covered } of [
  { width: 360, height: 740, covered: 300 },
  { width: 412, height: 915, covered: 340 },
  { width: 740, height: 360, covered: 160 },
]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`typing on the Screen: the arrow brings the keys back (${width}x${height}, ${colorScheme})`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await typeOnScreen(page, covered);
      const shot = async (state: string) => {
        const folder = process.env['PC_SHOTS'];
        if (folder)
          await screenshot(
            page,
            `${folder}/arrow-${info.project.name}-${width}x${height}-${colorScheme}-${state}.png`,
          );
      };
      await shot('typing');

      const arrow = page.locator('.keys-back .toggle');
      await expect(arrow).toHaveAccessibleName('Mostrar as teclas');
      const parts = await page
        .locator(
          'app-pc-screen-page :is(.keys-back .toggle, .echo-line, .echo-paste, .corner button)',
        )
        .evaluateAll((all) =>
          all.map((one) => {
            const { left, top, right, bottom } = one.getBoundingClientRect();
            return { name: one.className, left, top, right, bottom };
          }),
        );
      expect(parts.length).toBeGreaterThanOrEqual(4);
      for (const [at, one] of parts.entries()) {
        for (const other of parts.slice(at + 1)) {
          const apart =
            other.left >= one.right - 0.5 ||
            other.right <= one.left + 0.5 ||
            other.top >= one.bottom - 0.5 ||
            other.bottom <= one.top + 0.5;
          expect(apart, JSON.stringify({ one, other })).toBe(true);
        }
      }
      const box = (await arrow.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(height - covered);

      await arrow.click();
      await coverWindow(page, 0);
      await expect(page.locator(ROW_ARROW)).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator(ROW_ARROW)).toBeFocused();
      await expect(arrow).toHaveCount(0);
      await settle(page);
      await shot('keys');

      // Left open, the row only shows again.
      await page.locator('app-pc-bottom-keys.bottom [data-key="keyboard"]').click();
      await coverWindow(page, covered);
      await page.locator('.keys-back .toggle').click();
      await coverWindow(page, 0);
      await expect(page.locator(ROW_ARROW)).toHaveAttribute('aria-expanded', 'true');
      await expect(page.locator(ROW_ARROW)).toBeFocused();
    });
  }
}

import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockPcApi, type PcMock } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'] };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

const area = (page: Page) => page.locator('app-pc-screen-page .frame');
const ask = (page: Page) => page.getByRole('button', { name: 'Tentar abrir a tela do PC' });
const icon = (page: Page) => ask(page).locator('svg');
/** The class that runs a lap (`ui-sweep` and `sweep-still` are others). */
const LAP = /(^| )sweep( |$)/;
const offers = () => pc.sent('/rtc/offer').filter((body) => body['parentSessionId']).length;

/** The icon at rest in the exact centre of the area, with nothing else in it. */
async function expectOnlyIcon(page: Page): Promise<void> {
  await expect(icon(page)).toBeVisible();
  await expect(icon(page)).toHaveCSS('opacity', '1');
  const outer = (await area(page).boundingBox())!;
  const inner = (await icon(page).boundingBox())!;
  expect(inner.width).toBeGreaterThanOrEqual(56);
  expect(inner.width).toBeLessThanOrEqual(72);
  expect(Math.abs(inner.x + inner.width / 2 - outer.x - outer.width / 2)).toBeLessThanOrEqual(0.5);
  expect(Math.abs(inner.y + inner.height / 2 - outer.y - outer.height / 2)).toBeLessThanOrEqual(
    0.5,
  );
  await expect(area(page)).toHaveText('');
  await expect(area(page).getByRole('button')).toHaveCount(1);
  // The whole area answers to the tap: its button covers it, less the border.
  const button = (await ask(page).boundingBox())!;
  expect(button.width).toBeGreaterThanOrEqual(outer.width - 2.5);
  expect(button.height).toBeGreaterThanOrEqual(outer.height - 2.5);
}

for (const [width, height] of [
  [360, 740],
  [412, 915],
  [1280, 800],
]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    for (const reducedMotion of ['no-preference', 'reduce'] as const) {
      test(`the icon alone, in the centre (${width}x${height}, ${colorScheme}, motion ${reducedMotion})`, async ({
        page,
      }, info) => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ colorScheme, reducedMotion });
        pc.screenOfferFailure = { status: 503, kind: 'agent-offline' };
        await page.goto('/pc/tela');
        await expectOnlyIcon(page);
        await expect(page.locator('app-pc-screen-page .note')).toHaveCount(0);
        await expectNoHorizontalScroll(page);
        const { violations } = await new AxeBuilder({ page })
          .include('app-pc-screen-page')
          .analyze();
        expect(violations.map((one) => one.id)).toEqual([]);
        await screenshot(page, info.outputPath('unavailable.png'));
      });
    }
  }
}

test('a slow opening shows only the light at first, and the icon after about 4 s', async ({
  page,
}) => {
  await page.goto('/pc/tela');
  await expect(area(page).locator('.ui-sweep.sweep')).toBeAttached();
  await page.waitForTimeout(2_000);
  await expect(icon(page)).toHaveCount(0);
  await expect(icon(page)).toBeVisible({ timeout: 4_000 });
  // The try goes on under it, and its image takes the place of the icon.
  await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
  await injectRtcScreenFrame(page, 640, 360, 1);
  await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
  await expect(ask(page)).toHaveCount(0);
  expect(offers()).toBe(1);
});

test('the refusal stays under the area, never over it', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  pc.screenOfferFailure = { status: 403, kind: 'pc-device-denied' };
  await page.goto('/pc/tela');
  await expectOnlyIcon(page);
  const outer = (await area(page).boundingBox())!;
  const note = (await page.locator('app-pc-screen-page .note').boundingBox())!;
  expect(note.y).toBeGreaterThanOrEqual(outer.y + outer.height);
});

test('a tap anywhere in the area asks again and gives a whole lap, even refused at once', async ({
  page,
}) => {
  // A refusal is not asked again by itself, so the light only moves for the tap.
  pc.screenOfferFailure = { status: 403, kind: 'pc-direct-forbidden' };
  await page.goto('/pc/tela');
  await expect(icon(page)).toBeVisible();
  const light = area(page).locator('.ui-sweep');
  await expect(light).not.toHaveClass(LAP);
  const before = offers();
  const lap = light.evaluate(
    (element) =>
      new Promise<number>((resolve) => {
        let start = 0;
        element.addEventListener('animationstart', (event) => {
          if (event.animationName.endsWith('ring-sweep-in')) start = event.timeStamp;
        });
        element.addEventListener('animationend', (event) => {
          if (event.animationName.endsWith('ring-sweep-out')) resolve(event.timeStamp - start);
        });
      }),
  );
  const box = (await area(page).boundingBox())!;
  await page.mouse.click(box.x + 30, box.y + box.height - 60);
  await expect.poll(offers).toBe(before + 1);
  // The lap of the shared light lasts 2.5 s.
  expect(await lap).toBeGreaterThan(2_300);
  await expect(light).not.toHaveClass(LAP);
  expect(offers()).toBe(before + 1);
});

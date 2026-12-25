import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockPcApi } from './pc-mock';
import {
  closeRtcScreen,
  injectRtcScreenFrame,
  injectRtcScreenMonitors,
  installFakeRtc,
} from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const MONITORS = [
  { id: 1, primary: true, width: 1920, height: 1080 },
  { id: 2, primary: false, width: 1280, height: 1024 },
];

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'] };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

interface Rect {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

const rectOf = (page: Page, selector: string): Promise<Rect> =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const { top, right, bottom, left } = element.getBoundingClientRect();
      return { top, right, bottom, left };
    });

async function openLoading(page: Page): Promise<void> {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/pc/tela');
  // The first load of the app on a cold runner can take a while.
  await expect(page.locator('app-pc-screen-page .loading')).toBeVisible({ timeout: 15_000 });
}

async function showImage(page: Page): Promise<void> {
  await injectRtcScreenMonitors(page, MONITORS);
  await injectRtcScreenFrame(page, 1280, 720, 1);
  await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
}

/** The whole image, with its monitor dots, fits the screen area and the window: nothing is cut at the bottom. */
async function expectWholeImage(page: Page): Promise<void> {
  const frame = await rectOf(page, 'app-pc-screen-page .frame');
  const stage = await rectOf(page, 'app-pc-screen-page .stage');
  const dots = await rectOf(page, 'app-pc-screen-page .monitors');
  const height = page.viewportSize()!.height;
  expect(stage.bottom).toBeLessThanOrEqual(frame.bottom + 0.5);
  expect(stage.right).toBeLessThanOrEqual(frame.right + 0.5);
  expect(frame.bottom).toBeLessThanOrEqual(height + 0.5);
  expect(dots.bottom).toBeLessThanOrEqual(frame.bottom + 0.5);
  // The very corner of the screen area, on one line with the mouse key.
  const mouse = await rectOf(page, 'app-pc-screen-page .mouse');
  expect(frame.bottom - dots.bottom).toBeLessThan(12);
  expect(frame.right - dots.right).toBeLessThan(12);
  expect(mouse.top).toBeCloseTo(dots.top, 0);
  expect(mouse.bottom - mouse.top).toBeCloseTo(dots.bottom - dots.top, 0);
}

test.describe('desktop window (1366x768)', () => {
  test.use({ viewport: { width: 1366, height: 768 } });

  test('the whole image fits the screen area with the keys put away and shown', async ({
    page,
  }) => {
    await openLoading(page);
    await showImage(page);
    await expectWholeImage(page);

    await page.getByRole('button', { name: 'Mostrar as teclas' }).click();
    await expect(page.getByRole('button', { name: 'Esconder as teclas' })).toBeVisible();
    await expectWholeImage(page);
    // The keys sit under the image, not on top of it (their labels stay readable).
    const frame = await rectOf(page, 'app-pc-screen-page .frame');
    const keys = await rectOf(page, 'app-pc-bottom-keys .keys');
    expect(frame.bottom).toBeLessThanOrEqual(keys.top + 0.5);
  });
});

test.describe('phone (390x844)', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('the screen area keeps its place when the first image arrives', async ({ page }) => {
    await openLoading(page);
    const before = await rectOf(page, 'app-pc-screen-page .frame');
    await showImage(page);
    const after = await rectOf(page, 'app-pc-screen-page .frame');
    expect(after.top).toBeCloseTo(before.top, 0);
  });

  test('says it is opening the screen once, to a screen reader only', async ({ page }) => {
    await openLoading(page);
    await expect(page.locator('app-pc-screen-page').getByRole('status')).toHaveText(
      'Abrindo a tela do PC',
    );
    await expect(page.locator('app-pc-screen-page .frame')).toHaveText('');
  });
});

test.describe('portrait monitor on a short phone (390x600)', () => {
  test.use({ viewport: { width: 390, height: 600 } });

  test('the whole image of a portrait monitor fits the screen area', async ({ page }) => {
    await openLoading(page);
    await injectRtcScreenMonitors(page, [
      { id: 1, primary: true, width: 1080, height: 1920 },
      MONITORS[1],
    ]);
    await injectRtcScreenFrame(page, 1080, 1920, 1);
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
    await expectWholeImage(page);

    await page.getByRole('button', { name: 'Mostrar as teclas' }).click();
    await expect(page.getByRole('button', { name: 'Esconder as teclas' })).toBeVisible();
    await expectWholeImage(page);
  });
});

const SIZES = [
  { width: 390, height: 844 },
  { width: 360, height: 780 },
  { width: 412, height: 915 },
  { width: 844, height: 390 },
  { width: 780, height: 360 },
  { width: 915, height: 412 },
  { width: 1366, height: 768 },
];

for (const size of SIZES) {
  test.describe(`${size.width}x${size.height}`, () => {
    test.use({ viewport: size });

    test('the screen area neither jumps nor overflows while the screen drops and reconnects', async ({
      page,
    }) => {
      await openLoading(page);
      await showImage(page);
      const live = await rectOf(page, 'app-pc-screen-page .frame');
      const noOverflow = () =>
        page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
      expect(await noOverflow()).toBe(true);
      expect(live.bottom).toBeLessThanOrEqual(size.height + 0.5);

      await closeRtcScreen(page);
      await expect(page.locator('app-pc-screen-page .reconnecting')).toBeVisible();
      const reconnecting = await rectOf(page, 'app-pc-screen-page .frame');
      expect(reconnecting).toEqual(live);
      expect(await noOverflow()).toBe(true);

      await injectRtcScreenMonitors(page, MONITORS);
      await injectRtcScreenFrame(page, 1280, 720, 2);
      await expect(page.locator('app-pc-screen-page .reconnecting')).toHaveCount(0);
      expect(await rectOf(page, 'app-pc-screen-page .frame')).toEqual(live);
      expect(await noOverflow()).toBe(true);
    });
  });
}

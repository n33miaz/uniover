import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

/** How far the arrow may walk between closed and open: the same finger must still be on it. */
const SAME_PLACE_PX = 16;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = {
    ...pc.status,
    capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1', 'pc.clipboard.v1'],
  };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

const arrow = (page: Page) => page.locator('app-pc-bottom-keys .toggle');
const keys = (page: Page) => page.locator('app-pc-bottom-keys .key');

async function open(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(arrow(page)).toBeVisible({ timeout: 15_000 });
  if (path === '/pc/tela') {
    await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
  }
  await settle(page);
}

/** Waits until nothing in the bar moves any more, however slow the runner is. */
const still = (page: Page) =>
  page.evaluate(async () => {
    const bar = document.querySelector('app-pc-bottom-keys')!;
    const frame = () => new Promise((done) => requestAnimationFrame(done));
    await frame();
    await frame();
    while (bar.getAnimations({ subtree: true }).length > 0) await frame();
  });

const boxes = (page: Page) =>
  page.evaluate(() => {
    const box = (element: Element) => {
      const { left, top, right, bottom } = element.getBoundingClientRect();
      return { left, top, right, bottom };
    };
    return {
      arrow: box(document.querySelector('app-pc-bottom-keys .toggle')!),
      pill: box(document.querySelector('app-pc-bottom-keys .pill')!),
      keys: [...document.querySelectorAll('app-pc-bottom-keys .round')].map(box),
    };
  });

const SIZES = [
  { width: 390, height: 844 },
  { width: 320, height: 568 },
  { width: 844, height: 390 },
  { width: 568, height: 320 },
];

for (const path of ['/pc', '/pc/tela'] as const) {
  for (const size of SIZES) {
    test(`${path} at ${size.width}x${size.height}: the arrow opens into the row and closes in the same place`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      await open(page, path);
      if ((await arrow(page).getAttribute('aria-expanded')) === 'true') await arrow(page).click();
      await still(page);
      const closed = await boxes(page);
      await expect(arrow(page)).toHaveAccessibleName('Mostrar as teclas');
      await expect(keys(page).first()).toBeHidden();

      await arrow(page).click();
      await still(page);
      const opened = await boxes(page);
      await expect(arrow(page)).toHaveAccessibleName('Esconder as teclas');
      expect(Math.abs(opened.arrow.left - closed.arrow.left)).toBeLessThanOrEqual(SAME_PLACE_PX);
      expect(Math.abs(opened.arrow.top - closed.arrow.top)).toBeLessThanOrEqual(SAME_PLACE_PX);
      expect(opened.arrow.right - opened.arrow.left).toBeGreaterThanOrEqual(44);
      expect(opened.arrow.bottom - opened.arrow.top).toBeGreaterThanOrEqual(44);

      // The row is inside the window and holds every key, none of them under the arrow or another key.
      const { pill } = opened;
      expect(pill.left).toBeGreaterThanOrEqual(0);
      expect(pill.right).toBeLessThanOrEqual(size.width);
      expect(pill.top).toBeGreaterThanOrEqual(0);
      expect(pill.bottom).toBeLessThanOrEqual(size.height);
      expect(opened.keys).toHaveLength(4);
      const all = [opened.arrow, ...opened.keys];
      for (const [index, key] of opened.keys.entries()) {
        expect(key.left).toBeGreaterThanOrEqual(pill.left);
        expect(key.right).toBeLessThanOrEqual(pill.right);
        expect(key.top).toBeGreaterThanOrEqual(pill.top);
        expect(key.bottom).toBeLessThanOrEqual(pill.bottom);
        const before = all[index];
        const apart = Math.max(key.left - before.right, key.top - before.bottom);
        expect(apart, `key ${index}`).toBeGreaterThanOrEqual(-2);
      }

      await arrow(page).click();
      await still(page);
      expect((await boxes(page)).arrow).toEqual(closed.arrow);
    });
  }

  const kept = path === '/pc' ? 'opens the keys again' : 'keeps the keys as they were left';
  test(`${path}: a reload ${kept}`, async ({ page }) => {
    await page.setViewportSize(SIZES[0]);
    await open(page, path);
    const first = await arrow(page).getAttribute('aria-expanded');
    await arrow(page).click();
    await expect(arrow(page)).not.toHaveAttribute('aria-expanded', first!);
    const left = (await arrow(page).getAttribute('aria-expanded'))!;
    await open(page, path);
    await expect(arrow(page)).toHaveAttribute('aria-expanded', path === '/pc' ? 'true' : left);
  });

  test(`${path}: Esc closes the row and the arrow keeps the focus`, async ({ page }) => {
    await page.setViewportSize(SIZES[0]);
    await open(page, path);
    if ((await arrow(page).getAttribute('aria-expanded')) === 'false') await arrow(page).click();
    // Until the open row is rendered its keys take no focus, and Esc still belongs to the page.
    await expect(arrow(page)).toHaveAttribute('aria-expanded', 'true');
    await keys(page).nth(1).focus();
    await expect(keys(page).nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(arrow(page)).toHaveAttribute('aria-expanded', 'false');
    await expect(arrow(page)).toBeFocused();
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`the mouse has no small target or accessibility failure, open or closed (${colorScheme})`, async ({
    page,
  }) => {
    await page.setViewportSize(SIZES[1]);
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await open(page, '/pc');
    for (const state of ['open', 'closed']) {
      expect(await smallTargets(page), state).toEqual([]);
      await expectNoA11yViolations(page);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        state,
      ).toBe(true);
      await arrow(page).click();
    }
  });
}

test('closed, only the arrow takes the touch: beside it the image is still there', async ({
  page,
}) => {
  await page.setViewportSize(SIZES[0]);
  await open(page, '/pc/tela');
  const { arrow: box } = await boxes(page);
  const beside = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest('app-pc-bottom-keys, .frame')?.className,
    { x: box.right + 12, y: (box.top + box.bottom) / 2 },
  );
  expect(beside).toContain('frame');
});

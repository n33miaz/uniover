import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { READY, type PcMock, mockPcApi } from './pc-mock';
import { installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

/** The longest an animation of the app may last (DESIGN.md, 3.7). */
const LONGEST_MS = 360;

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status = { ...READY, apps: [...READY.apps] };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

for (const path of ['/pc/atalhos', '/pc/midia', '/pc/controles', '/pc/area-de-transferencia']) {
  test(`${path}: the state stands on the line of the header and covers nothing`, async ({
    page,
  }) => {
    await page.goto(path);
    await expect(page.locator('app-pc-page .status')).toHaveAttribute('data-phase', 'ready');
    await settle(page);
    const { dot, title, head, content } = await page.evaluate(() => {
      const box = (selector: string) => {
        const { left, right, top, bottom } = document
          .querySelector(selector)!
          .getBoundingClientRect();
        return { left, right, top, bottom };
      };
      const page = document.querySelector('app-pc-page .area')!.querySelector('router-outlet')!;
      return {
        dot: box('app-pc-page .status'),
        title: box('app-page-top-bar h1'),
        head: box('app-page-top-bar .back'),
        content: page.nextElementSibling!.getBoundingClientRect().top,
      };
    });
    expect(Math.abs((dot.top + dot.bottom) / 2 - (head.top + head.bottom) / 2)).toBeLessThan(1);
    expect(dot.left).toBeGreaterThanOrEqual(title.right);
    expect(dot.right).toBeLessThanOrEqual(360);
    // Only the padding of the page is left between the header and the content.
    expect(content - head.bottom).toBeLessThanOrEqual(24);
    await expectNoHorizontalScroll(page);
    await expectNoA11yViolations(page);
  });
}

test('the question that waits on the PC is told in three lines at most', async ({ page }) => {
  await page.goto('/pc');
  await expect(page.locator('app-pc-page .status')).toHaveAttribute('data-phase', 'ready');
  pc.commandFailure = { status: 403, kind: 'pc-device-pending' };
  await page.locator('app-pc-bottom-keys [data-key="shortcuts"]').click();
  await page.locator('app-pc-shortcut-sheet [data-group="edit"] h3 button').click();
  await page.locator('app-pc-shortcut-sheet [data-shortcut="save"]').click();
  await page.keyboard.press('Escape');
  const text = page.locator('app-pc-page .pc > .notice > span');
  await expect(text).toContainText('Clique em Sim');
  const lines = await text.evaluate((span) => {
    const range = document.createRange();
    range.selectNodeContents(span);
    return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size;
  });
  expect(lines).toBeLessThanOrEqual(3);
});

test('the bottom keys slide within the limit of the motion tokens', async ({ page }) => {
  pc.status = { ...READY, capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'] };
  await page.goto('/pc/tela');
  await expect(page.locator('app-pc-bottom-keys .toggle')).toBeVisible();
  const longest = await page.evaluate(() => {
    const ms = (list: string) =>
      list.split(',').map((time) => parseFloat(time) * (time.trim().endsWith('ms') ? 1 : 1000));
    const host = document.querySelector('app-pc-bottom-keys')!;
    host.classList.remove('collapsed');
    return Math.max(
      ...[host, ...host.querySelectorAll('.pill, .toggle, .turn, .key')].map((element) => {
        const style = getComputedStyle(element);
        return Math.max(...ms(style.transitionDuration)) + Math.max(...ms(style.transitionDelay));
      }),
    );
  });
  expect(longest).toBeGreaterThan(0);
  expect(longest).toBeLessThanOrEqual(LONGEST_MS);
});

/** Opens and closes the panel of keys; answers what moved on its way out, with how long. */
async function closePanel(page: Page) {
  await page.goto('/pc');
  await page.locator('app-pc-bottom-keys [data-key="keyboard"]').click();
  const more = page.getByRole('button', { name: 'Mais teclas', exact: true });
  await more.click();
  const panel = page.locator('app-pc-key-panel');
  await expect(panel).toBeVisible();
  await settle(page);
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { __left: seen });
    document.addEventListener('animationstart', ({ target }) => {
      const element = target as Element;
      if (!element.matches('app-pc-key-panel')) return;
      const { animationName, animationDuration, pointerEvents } = getComputedStyle(element);
      seen.push(`${animationName.replace(/^.*_/, '')} ${animationDuration} ${pointerEvents}`);
    });
  });
  await more.click();
  await expect(panel).toHaveCount(0);
  return page.evaluate(() => (window as unknown as { __left: string[] }).__left);
}

test('the panel of keys goes away in the time of an exit, out of reach of the finger', async ({
  page,
}) => {
  expect(await closePanel(page)).toEqual(['panel-out 0.16s none']);
});

test('with reduced motion the panel of keys leaves at once', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await closePanel(page)).toEqual([]);
});

test('the shortcuts and the settings open in the frame of the other sheets', async ({ page }) => {
  await page.setViewportSize({ width: 800, height: 900 });
  await page.goto('/pc');
  await page.locator('app-pc-bottom-keys [data-key="media"]').click();
  /** Where the grabber and the edges of the open sheet are. */
  const frame = async () => {
    const sheet = page.locator('dialog[open]');
    await expect(sheet).toBeVisible();
    await settle(page);
    return sheet.evaluate((dialog) => {
      const outer = dialog.getBoundingClientRect();
      const grabber = dialog.querySelector('.grabber')!.getBoundingClientRect();
      return { left: outer.left, width: outer.width, grabber: grabber.top - outer.top };
    });
  };
  const expected = await frame();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.locator('app-pc-bottom-keys [data-key="shortcuts"]').click();
  expect(await frame()).toEqual(expected);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
  expect(await frame()).toEqual(expected);
});

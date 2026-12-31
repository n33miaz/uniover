import { Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

// The API is mocked with Playwright routes, which do not see requests made by the service worker.
test.use({ serviceWorkers: 'block' });

const TABS = ['directions', 'numbers', 'touchpad'] as const;
type Tab = (typeof TABS)[number];

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await page.addInitScript(() => {
    const accountId = localStorage.getItem('uniover.account-id');
    if (!accountId) return;
    const key = `uniover.tv.prefs.v2.${encodeURIComponent(accountId)}`;
    localStorage.setItem(key, JSON.stringify({ showNumbers: true, showTouchpad: true }));
  });
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function openTv(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('app-directional-ring .ring')).toBeVisible();
}

async function showTab(page: Page, tab: Tab): Promise<void> {
  const index = TABS.indexOf(tab);
  await page.locator('.pager').evaluate((pager, i) => {
    pager.scrollTo({ left: i * pager.clientWidth, behavior: 'instant' });
  }, index);
  await expect(page.locator(`.panel[data-page="${tab}"]`)).not.toHaveAttribute('inert', '');
}

/** Left and right edges of the three blocks, as drawn. The touchpad frame may be wider than its touch surface. */
async function edges(page: Page, tab: Tab) {
  return page.evaluate((name) => {
    const rect = (selector: string) => {
      const box = document.querySelector(selector)!.getBoundingClientRect();
      return { left: box.left, right: box.right };
    };
    const main = () => {
      if (name === 'directions') return rect('app-directional-ring .ring');
      if (name === 'numbers') return rect('app-number-pad .keypad');
      const pad = document.querySelector('app-touchpad-surface .pad')!;
      const box = pad.getBoundingClientRect();
      const frame = getComputedStyle(pad, '::before');
      if (frame.content === 'none') return { left: box.left, right: box.right };
      const own = getComputedStyle(pad);
      return {
        left: box.left + parseFloat(own.borderLeftWidth) + parseFloat(frame.left),
        right: box.right - parseFloat(own.borderRightWidth) - parseFloat(frame.right),
      };
    };
    return {
      width: document.documentElement.clientWidth,
      top: rect('app-tv-shortcut-row .top'),
      main: main(),
      bottom: rect('app-tv-bottom-keys .bottom'),
    };
  }, tab);
}

async function expectTouchTargets(page: Page): Promise<void> {
  const smallest = await page.locator('app-tv-bottom-keys button').evaluateAll((buttons) =>
    Math.min(
      ...buttons.map((button) => {
        const box = button.getBoundingClientRect();
        return Math.min(box.width, box.height);
      }),
    ),
  );
  expect(smallest).toBeGreaterThanOrEqual(44);
}

test('the shortcut row, the main area and the bottom keys share their edges on a phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openTv(page);
  for (const tab of TABS) {
    await showTab(page, tab);
    const { top, main, bottom } = await edges(page, tab);
    for (const [name, box] of Object.entries({ main, bottom })) {
      expect(box.left, `${tab} ${name} left`).toBeCloseTo(top.left, 0);
      expect(box.right, `${tab} ${name} right`).toBeCloseTo(top.right, 0);
    }
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  }
});

test('in two columns the main area keeps the distance of the right column', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await openTv(page);
  for (const tab of TABS) {
    await showTab(page, tab);
    const { width, top, main, bottom } = await edges(page, tab);
    expect(bottom.left, `${tab} bottom left`).toBeCloseTo(top.left, 0);
    expect(bottom.right, `${tab} bottom right`).toBeCloseTo(top.right, 0);
    // The ring is a circle capped at 360 px: it stays centred in its column instead of filling it.
    if (tab !== 'directions') {
      expect(main.left, `${tab} outer distance`).toBeCloseTo(width - top.right, 0);
    }
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  }
});

test('the frame margin of the touchpad stays outside its touch surface', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openTv(page);
  await showTab(page, 'touchpad');
  const onSurface = await page.locator('app-touchpad-surface .pad').evaluate((pad) => {
    const box = pad.getBoundingClientRect();
    const hit = document.elementFromPoint(box.left - 10, box.top + box.height / 2);
    return { gap: box.left - 16, onSurface: pad.contains(hit) };
  });
  expect(onSurface.gap).toBeGreaterThanOrEqual(12);
  expect(onSurface.onSurface).toBe(false);
});

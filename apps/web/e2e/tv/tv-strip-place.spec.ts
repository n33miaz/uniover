import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import {
  HOT_STATE,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

// The API is mocked by Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function openTv(page: Page, prefs: Record<string, unknown> = {}) {
  if (Object.keys(prefs).length > 0) {
    await page.goto('/tv');
    await page.evaluate((value) => {
      const account = localStorage.getItem('uniover.account-id') ?? '';
      localStorage.setItem(`uniover.tv.prefs.v2.${account}`, JSON.stringify(value));
    }, prefs);
  }
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', HOT_STATE);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('.shortcuts .shortcut').first()).toBeVisible();
}

/** The clear space over the strip (up to the header), under it (down to the pad) and under the pad (down to the row). */
const gaps = (page: Page) =>
  page.evaluate(() => {
    const rect = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const tile = rect('.shortcuts .shortcut');
    return {
      above: tile.top - rect('.head').bottom,
      below: rect('.ring').top - tile.bottom,
      under: rect('.aux-row').top - rect('.ring').bottom,
      ring: rect('.ring').width,
      scroll: document.documentElement.scrollHeight - window.innerHeight,
    };
  });

/** Every box of the page but the notice itself. */
const boxes = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.tv, .tv *')]
      .filter((el) => !el.closest('.tv-notice, svg, .level, .ui-visually-hidden'))
      .map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return `${el.tagName}.${el.classList[0] ?? ''} ${[x, y, width, height].map((n) => n.toFixed(1)).join(' ')}`;
      }),
  );

const PHONES = [
  { width: 360, height: 640 },
  { width: 360, height: 740 },
  { width: 390, height: 664 },
  { width: 390, height: 844 },
  { width: 412, height: 915 },
  { width: 768, height: 1024 },
] as const;

for (const size of PHONES) {
  test(`the gaps over and under the strip and under the pad are equal at ${size.width}x${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openTv(page);
    const { above, below, under, ring, scroll } = await gaps(page);
    expect(Math.abs(above - below), `${above} over, ${below} under`).toBeLessThanOrEqual(2);
    expect(Math.abs(below - under), `${below} over the pad, ${under} under`).toBeLessThanOrEqual(2);
    expect(above).toBeGreaterThanOrEqual(5);
    expect(scroll).toBeLessThanOrEqual(0);
    // The pad takes the free height first: the gaps only share what is left at its full width.
    const full = size.width >= 640 ? 360 : size.width - 32 - 4;
    if (above > 8) expect(ring).toBeCloseTo(full, 0);
  });
}

test('with the pills in a row the three gaps are still the same', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await openTv(page, { pillLayout: 'row' });
  const { above, below, under } = await gaps(page);
  expect(Math.abs(above - below), `${above} over, ${below} under`).toBeLessThanOrEqual(2);
  expect(Math.abs(below - under), `${below} over the pad, ${under} under`).toBeLessThanOrEqual(2);
});

for (const size of [
  { width: 360, height: 740 },
  { width: 412, height: 915 },
]) {
  test(`no box moves when a notice comes and goes at ${size.width}x${size.height}`, async ({
    page,
  }) => {
    await page.setViewportSize(size);
    await openTv(page);
    const notice = page.locator('.tv-notice.shown');
    const quiet = await boxes(page);
    await emitSse(page, 'tv.state', { ...HOT_STATE, wakeHints: ['replug'] });
    await expect(notice).toBeVisible();
    expect(await boxes(page)).toEqual(quiet);

    // It lies over the header, clear of the strip, of the way back and of the power key.
    const line = (await notice.boundingBox())!;
    const box = async (selector: string) => (await page.locator(selector).boundingBox())!;
    const head = await box('.head');
    const back = await box('.head .back');
    const power = await box('.head .power');
    const tile = (await page.locator('.shortcuts .shortcut').first().boundingBox())!;
    expect(line.y).toBeLessThan(head.y + head.height);
    expect(line.y + line.height).toBeLessThanOrEqual(tile.y);
    expect(line.x).toBeGreaterThanOrEqual(back.x + back.width);
    expect(line.x + line.width).toBeLessThanOrEqual(power.x);

    await emitSse(page, 'tv.state', HOT_STATE);
    await expect(notice).toHaveCount(0);
    expect(await boxes(page)).toEqual(quiet);
  });

  test(`the waiting shapes keep the places of the page at ${size.width}x${size.height}`, async ({
    context,
    page,
  }) => {
    await page.setViewportSize(size);
    await openTv(page);
    const tile = (await page.locator('.shortcuts .shortcut').first().boundingBox())!;
    const ring = (await page.locator('.ring').boundingBox())!;
    const row = (await page.locator('.aux-row').boundingBox())!;

    const source = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
    const drawing = await context.newPage();
    await drawing.setViewportSize(size);
    await drawing.setContent(
      source('src/index.html').replace('<script src="boot-skeleton.js" defer></script>', ''),
    );
    await drawing.addStyleTag({ content: source('src/styles.css') });
    await drawing.addStyleTag({ content: source('src/boot-skeleton.css') });
    await drawing.evaluate(() => document.documentElement.setAttribute('data-boot', 'tv'));
    const drawnTile = (await drawing.locator('.bs-tv .bs-tile').first().boundingBox())!;
    const drawnRing = (await drawing.locator('.bs-tv .bs-ring').boundingBox())!;
    const drawnButton = (await drawing.locator('.bs-tv .bs-tv-dots .bs-pip').nth(1).boundingBox())!;
    await drawing.close();
    expect(Math.abs(drawnTile.y - tile.y), 'strip').toBeLessThanOrEqual(2);
    expect(Math.abs(drawnRing.y - ring.y), 'top of the pad').toBeLessThanOrEqual(2);
    expect(Math.abs(drawnRing.width - ring.width), 'width of the pad').toBeLessThanOrEqual(2);
    expect(Math.abs(drawnButton.y - row.y), 'Inputs button').toBeLessThanOrEqual(2);
    expect(drawnButton.height, 'height of the Inputs button').toBeCloseTo(44, 0);
    expect(drawnButton.width, 'the button is a pill').toBeGreaterThan(80);
    const middle = drawnButton.x + drawnButton.width / 2;
    expect(Math.abs(middle - row.x - row.width / 2), 'middle of the row').toBeLessThanOrEqual(2);
  });
}

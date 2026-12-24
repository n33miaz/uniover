import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames, settle, smallTargets } from '../screens/screen-helpers';
import { sampleColors, shoot } from '../tv/pixels';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { coverWindow, installFakeKeyboard } from './fake-keyboard';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';

/** Each window with the height a phone (or tablet) keyboard takes in it. */
const SIZES = [
  { width: 320, height: 568, keyboard: 253 },
  { width: 360, height: 740, keyboard: 320 },
  { width: 412, height: 915, keyboard: 340 },
  { width: 768, height: 1024, keyboard: 400 },
] as const;
const SCHEMES = ['light', 'dark'] as const;
const TABS = { mouse: '/pc', screen: '/pc/tela' } as const;
type Tab = keyof typeof TABS;
const AREA: Record<Tab, string> = {
  mouse: 'app-pc-mouse-page .pad',
  screen: 'app-pc-screen-page .frame',
};

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = {
    ...pc.status,
    capabilities: [
      'pc.rtc.v1',
      'pc.screen.v1',
      'pc.abs.v1',
      'pc.clipboard.v1',
      'pc.key.v2',
      'pc.text.v2',
    ],
  };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
  await installFakeKeyboard(page);
});

const arrow = (page: Page) => page.locator('app-pc-bottom-keys .toggle');

async function open(page: Page, tab: Tab): Promise<void> {
  await page.goto(TABS[tab]);
  await expect(arrow(page)).toBeVisible({ timeout: 15_000 });
  if (tab === 'screen') {
    await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
  }
  await settle(page);
}

async function setKeys(page: Page, shown: boolean): Promise<void> {
  const want = String(shown);
  if ((await arrow(page).getAttribute('aria-expanded')) !== want) await arrow(page).click();
  await expect(arrow(page)).toHaveAttribute('aria-expanded', want);
  await afterFrames(page, 3);
}

const noSideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** What the two tabs have in common: the place and the corner of the area, and the place of the bar under it. */
const shape = (page: Page, tab: Tab) =>
  page.evaluate((selector) => {
    const area = document.querySelector(selector)!;
    const box = area.getBoundingClientRect();
    const bar = document.querySelector('app-pc-bottom-keys .pill')!.getBoundingClientRect();
    return {
      area: { x: box.x, width: box.width, top: box.top },
      corner: getComputedStyle(area).borderRadius,
      bar: { x: bar.x, width: bar.width, top: bar.top, height: bar.height },
    };
  }, AREA[tab]);

for (const { width, height } of SIZES) {
  for (const colorScheme of SCHEMES) {
    test(`Mouse and Screen share one frame at ${width}x${height} (${colorScheme})`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const seen: Partial<Record<Tab, unknown>> = {};
      for (const tab of ['mouse', 'screen'] as const) {
        await open(page, tab);
        await setKeys(page, true);
        const shown = await shape(page, tab);
        // The bar is exactly as wide as the area above it.
        expect(shown.bar.x).toBeCloseTo(shown.area.x, 1);
        expect(shown.bar.width).toBeCloseTo(shown.area.width, 1);
        await screenshot(
          page,
          join(SHOTS, `frame-${info.project.name}-${width}-${colorScheme}-${tab}.png`),
        );
        await setKeys(page, false);
        seen[tab] = { shown, closed: await shape(page, tab) };
        expect(await noSideScroll(page)).toBe(true);
      }
      expect(seen.screen).toEqual(seen.mouse);
    });
  }
}

for (const { width, height } of [SIZES[0], SIZES[2]]) {
  test(`a finger in any corner colours the mouse area up to its border at ${width}x${height}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await open(page, 'mouse');
    await setKeys(page, true);
    const pad = page.locator(AREA.mouse);
    const rest = (await pad.boundingBox())!;
    const { x, y } = rest;
    const right = x + rest.width;
    const bottom = y + rest.height;
    const radius = await pad.evaluate((area) => parseFloat(getComputedStyle(area).borderRadius));
    /** Just inside the border: along every side, and around the corners that hold no button. */
    const points: [number, number][] = [];
    for (const part of [0.25, 0.5, 0.75]) {
      points.push([x + rest.width * part, y + 6], [x + rest.width * part, bottom - 6]);
      points.push([x + 6, y + rest.height * part], [right - 6, y + rest.height * part]);
    }
    for (const angle of [0, 15, 30, 45, 60, 75, 90].map((degrees) => (degrees * Math.PI) / 180)) {
      const across = radius - (radius - 6) * Math.cos(angle);
      const down = radius - (radius - 6) * Math.sin(angle);
      points.push([x + across, y + down], [x + across, bottom - down]);
      points.push([right - across, bottom - down]);
    }

    for (const [fingerX, fingerY] of [
      [x + 9, y + 9],
      [right - 60, y + 4],
      [x + 9, bottom - 9],
      [right - 9, bottom - 9],
    ]) {
      // The pulse stops at its first frame, where the area is furthest from its resting look.
      await pad.evaluate((area) => {
        (area as HTMLElement).style.animationPlayState = 'paused';
      });
      await page.mouse.move(fingerX, fingerY);
      await page.mouse.down();
      await expect(pad).toHaveClass(/holding/);
      const held = (await pad.boundingBox())!;
      const colours = await sampleColors(page, await shoot(page, info), points);
      const fill = await pad.evaluate((area) => {
        const probe = document.createElement('i');
        probe.style.color = 'var(--a-accent-soft)';
        area.append(probe);
        const canvas = document.createElement('canvas').getContext('2d')!;
        canvas.fillStyle = getComputedStyle(probe).color;
        probe.remove();
        canvas.fillRect(0, 0, 1, 1);
        return Array.from(canvas.getImageData(0, 0, 1, 1).data);
      });
      await page.mouse.up();
      await expect(pad).not.toHaveClass(/holding/);

      expect(held, 'the area keeps its place and size').toEqual(rest);
      for (const [index, colour] of colours.entries()) {
        const off = Math.max(...colour.map((value, channel) => Math.abs(value - fill[channel])));
        expect(off, `${points[index].join(',')}: ${colour.join(',')}`).toBeLessThanOrEqual(3);
      }
    }
  });
}

/** The box of the last letter typed. */
const lastLetter = (page: Page) =>
  page.evaluate(() => {
    const texts = document.querySelectorAll('.echo-text');
    const node = texts[texts.length - 1]?.firstChild;
    if (!node?.textContent) return null;
    const range = document.createRange();
    range.setStart(node, node.textContent.length - 1);
    range.setEnd(node, node.textContent.length);
    const { left, right, top, bottom } = range.getBoundingClientRect();
    return { left, right, top, bottom };
  });

const boxOf = async (part: Locator) => {
  const box = (await part.boundingBox())!;
  return { ...box, right: box.x + box.width, bottom: box.y + box.height };
};

for (const { width, height, keyboard } of SIZES) {
  for (const tab of ['mouse', 'screen'] as const) {
    test(`${tab} at ${width}x${height}: what is typed stays in sight above the phone keyboard`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, tab);
      await setKeys(page, true);
      await page.locator('app-pc-bottom-keys [data-key="keyboard"]').click();
      await expect(page.getByLabel('Digitar no PC').filter({ visible: true })).toBeFocused();
      if (info.project.name === 's23-fe') {
        await page.setViewportSize({ width, height: height - keyboard });
        await coverWindow(page, 0);
      } else await coverWindow(page, keyboard);
      const visibleBottom = height - keyboard;

      const line = page.locator('.echo-line');
      for (const text of ['Bom dia', ', já mandei o relatório de ontem e a planilha nova']) {
        await page.keyboard.type(text);
        await expect(line).toHaveText(new RegExp(`${text.slice(-6)}$`));
        await afterFrames(page, 4);
        const row = await boxOf(page.locator('.echo'));
        const letter = (await lastLetter(page))!;
        expect(row.x).toBeGreaterThanOrEqual(0);
        expect(row.right).toBeLessThanOrEqual(width);
        expect(row.y).toBeGreaterThanOrEqual(0);
        expect(row.bottom).toBeLessThanOrEqual(visibleBottom + 0.5);
        expect(letter.left).toBeGreaterThanOrEqual(row.x);
        expect(letter.right).toBeLessThanOrEqual(row.right);
        const caret = await boxOf(page.locator('.echo-caret'));
        expect(caret.x).toBeGreaterThanOrEqual(letter.right - 0.5);
        expect(caret.right).toBeLessThanOrEqual(row.right);
        // Only the row of keys stands between the text and the phone keyboard, and neither covers the other.
        const bar = await boxOf(
          page.locator(tab === 'mouse' ? 'app-pc-action-bar' : 'app-pc-bottom-keys .pill'),
        );
        // A window the keyboard left wider than tall has the keys of the screen in a column, beside the text.
        const beside = (await page.locator('app-pc-bottom-keys.side').count()) > 0;
        if (!beside) {
          expect(row.bottom).toBeLessThanOrEqual(bar.y + 0.5);
          expect(bar.y - row.bottom).toBeLessThanOrEqual(24);
        } else expect(row.right).toBeLessThanOrEqual(bar.x);
        expect(bar.bottom).toBeLessThanOrEqual(visibleBottom + 0.5);
        const middle = { x: letter.right - 2, y: (letter.top + letter.bottom) / 2 };
        const onTop = await line.evaluate((element, { x, y }) => {
          // The floating line lets touches through: it takes them only to ask what is painted on top.
          const row = element.closest<HTMLElement>('.echo')!;
          row.style.pointerEvents = 'auto';
          const hit = document.elementFromPoint(x, y);
          row.style.pointerEvents = '';
          return element.contains(hit);
        }, middle);
        expect(onTop, 'nothing covers the last letter').toBe(true);
      }
      const size = await line.evaluate((element) => parseFloat(getComputedStyle(element).fontSize));
      expect(size).toBeGreaterThanOrEqual(18);
      await screenshot(page, join(SHOTS, `typing-${info.project.name}-${width}-${tab}.png`));
      expect(await noSideScroll(page)).toBe(true);
      // Seven keys of 44 px do not fit side by side at 320 px.
      if (tab === 'mouse' && width >= 360) expect(await smallTargets(page)).toEqual([]);

      await page.keyboard.press('Backspace');
      await expect(line).toHaveText(/planilha nov$/);
      await expect(line).toHaveAttribute('aria-hidden', 'true');
      // Shortly after the last key it leaves.
      await expect(line).toHaveCount(0, { timeout: 8_000 });
    });
  }
}

for (const { width, height, keyboard } of [
  { width: 568, height: 320, keyboard: 170 },
  { width: 740, height: 360, keyboard: 200 },
]) {
  test(`mouse lying sideways at ${width}x${height}: the text is above the phone keyboard`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, 'mouse');
    await setKeys(page, true);
    await page.locator('app-pc-bottom-keys [data-key="keyboard"]').click();
    await coverWindow(page, keyboard);
    await page.keyboard.type('Bom dia');
    await expect(page.locator('.echo-line')).toHaveText('Bom dia');
    await expect
      .poll(async () => (await boxOf(page.locator('.echo'))).bottom)
      .toBeLessThanOrEqual(height - keyboard);
    expect((await boxOf(page.locator('.echo'))).y).toBeGreaterThanOrEqual(0);
  });
}

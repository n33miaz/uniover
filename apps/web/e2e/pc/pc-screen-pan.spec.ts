import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc, rtcLog } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });

/** Longer than the double-tap wait (280 ms): a click that was going to leave has left. */
const TAP_SETTLED_MS = 400;
/** Length of the keys' slide (`--pc-slide-ms`) and a margin for a slow runner. */
const KEYS_SETTLED_MS = 700;
/** How much of the image always stays inside the frame (`DEFAULT_IMAGE_VIEW.keepVisiblePx`). */
const KEEP_VISIBLE_PX = 80;

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'] };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page, { caps: ['pc.tap.v1'] });
  // The browser refuses to capture a pointer it did not create, as the synthetic fingers below.
  await page.addInitScript(() => {
    const capture = Element.prototype.setPointerCapture;
    Element.prototype.setPointerCapture = function (id) {
      if (id < 11) capture.call(this, id);
    };
  });
});

async function openImage(page: Page): Promise<void> {
  await page.goto('/pc/tela');
  await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
  await injectRtcScreenFrame(page, 640, 360, 1);
  await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
  await page.waitForTimeout(KEYS_SETTLED_MS);
  await settle(page);
}

const rectOf = (page: Page, selector: string): Promise<Rect> =>
  page.locator(`app-pc-screen-page ${selector}`).evaluate((element) => {
    const { x, y, width, height } = element.getBoundingClientRect();
    return { x, y, width, height };
  });
const frameRect = (page: Page) => rectOf(page, '.frame');
/** Where the image is once the last touch has been painted. */
async function imageRect(page: Page): Promise<Rect> {
  await afterFrames(page);
  return rectOf(page, 'canvas');
}

/** A point of the frame below the image, where there is nothing but the empty part. */
async function emptyPoint(page: Page) {
  const [frame, image] = [await frameRect(page), await imageRect(page)];
  const top = image.y + image.height;
  const bottom = frame.y + frame.height;
  expect(bottom - top).toBeGreaterThan(100);
  return { x: frame.x + frame.width / 2, y: top + (bottom - top) / 3 };
}

async function drag(page: Page, from: { x: number; y: number }, dx: number, dy: number) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + dx / 2, from.y + dy / 2, { steps: 4 });
  await page.mouse.move(from.x + dx, from.y + dy, { steps: 4 });
  await page.mouse.up();
}

/** Two fingers that land, walk by (dx, dy) together and lift: the pointer events a phone would send. */
async function twoFingers(
  page: Page,
  from: readonly [{ x: number; y: number }, { x: number; y: number }],
  to: readonly [{ x: number; y: number }, { x: number; y: number }],
) {
  await page.evaluate(
    ({ from, to }) => {
      const target = from.map((at) => document.elementFromPoint(at.x, at.y)!);
      const fire = (type: string, finger: number, at: { x: number; y: number }) =>
        target[finger].dispatchEvent(
          new PointerEvent(`pointer${type}`, {
            pointerId: 11 + finger,
            pointerType: 'touch',
            isPrimary: finger === 0,
            clientX: at.x,
            clientY: at.y,
            bubbles: true,
            cancelable: true,
          }),
        );
      // Fingers 11 and 12: numbers no mouse of the browser uses (see the capture above).
      for (const finger of [0, 1]) fire('down', finger, from[finger]);
      for (let step = 1; step <= 8; step++)
        for (const finger of [0, 1])
          fire('move', finger, {
            x: from[finger].x + ((to[finger].x - from[finger].x) * step) / 8,
            y: from[finger].y + ((to[finger].y - from[finger].y) * step) / 8,
          });
      for (const finger of [0, 1]) fire('up', finger, to[finger]);
    },
    { from, to },
  );
}

async function taps(page: Page): Promise<Record<string, unknown>[]> {
  const log = await rtcLog(page);
  return (log?.input ?? [])
    .filter((message) => message['k'] === 'cmd' && message['t'] === 'pc.tap.v1')
    .map((message) => (message['b'] ?? {}) as Record<string, unknown>);
}

/** Every pointer or wheel message the PC got, besides the sign of life of the channel. */
async function pointerMessages(page: Page): Promise<Record<string, unknown>[]> {
  return ((await rtcLog(page))?.pointer ?? []).filter(
    (message) => !['auth', 'ping'].includes(String(message['k'])),
  );
}

/** The painted pixels of the frame that the image does not cover: how many there are and which are not pure black. */
async function emptyPixels(page: Page): Promise<{ total: number; other: string[] }> {
  await afterFrames(page);
  const path = test.info().outputPath('empty-part.png');
  await screenshot(page, path);
  const shot = readFileSync(path).toString('base64');
  return page.evaluate(async (data) => {
    const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    // The picture has the pixels of the device, not of the page.
    const density = bitmap.width / innerWidth;
    const frame = document.querySelector<HTMLElement>('app-pc-screen-page .frame')!;
    const box = frame.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(frame).borderTopLeftRadius) + 2;
    // What is drawn over the frame: the image, the keys in its corner and the arrow of the bottom keys.
    const covers = [
      ...document.querySelectorAll(
        'app-pc-screen-page canvas, app-pc-screen-page .corner, app-pc-bottom-keys .toggle',
      ),
    ].map((element) => element.getBoundingClientRect());
    const other = new Set<string>();
    let total = 0;
    for (let y = Math.ceil(box.top) + 2; y < Math.floor(box.bottom) - 2; y++) {
      for (let x = Math.ceil(box.left) + 2; x < Math.floor(box.right) - 2; x++) {
        const corner =
          Math.min(x - box.left, box.right - x) < radius &&
          Math.min(y - box.top, box.bottom - y) < radius;
        const covered = covers.some(
          (rect) =>
            x > rect.left - 4 && x < rect.right + 4 && y > rect.top - 4 && y < rect.bottom + 4,
        );
        if (corner || covered || x >= innerWidth || y >= innerHeight) continue;
        total++;
        const [row, column] = [Math.floor(y * density), Math.floor(x * density)];
        const [r, g, b] = pixels.subarray((row * bitmap.width + column) * 4);
        if (r + g + b > 0 && other.size < 5) other.add(`${r},${g},${b}`);
      }
    }
    return { total, other: [...other] };
  }, shot);
}

async function expectBlackAround(page: Page, atLeast: number): Promise<void> {
  const { total, other } = await emptyPixels(page);
  expect(total).toBeGreaterThan(atLeast);
  expect(other).toEqual([]);
}

async function enterFullscreen(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Mais opções' })
    .getByRole('button', { name: 'Tela Cheia', exact: true })
    .click();
  await expect(page.locator('.shell')).toHaveClass(/full/);
  await expect(page.getByRole('dialog', { name: 'Mais opções' })).toHaveCount(0);
  await settle(page);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`the empty part of the PC screen (${scheme})`, () => {
    test.use({ colorScheme: scheme });

    test('is pure black around the image, at rest, moved, in full screen and sideways', async ({
      page,
    }) => {
      await openImage(page);
      await expectBlackAround(page, 20_000);

      await drag(page, await emptyPoint(page), 60, 90);
      await expectBlackAround(page, 20_000);

      await page.setViewportSize({ width: 844, height: 390 });
      await expect(page.locator('app-pc-page')).toHaveClass(/landscape/);
      await page.waitForTimeout(KEYS_SETTLED_MS);
      await expectBlackAround(page, 2_000);

      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator('app-pc-page')).not.toHaveClass(/landscape/);
      await enterFullscreen(page);
      await expectBlackAround(page, 20_000);
    });
  });
}

test('one finger on the empty part moves the image, up to the limit that keeps it at hand', async ({
  page,
}) => {
  await openImage(page);
  const [home, frame] = [await imageRect(page), await frameRect(page)];

  await drag(page, await emptyPoint(page), 40, 120);
  const moved = await imageRect(page);
  expect(moved.x - home.x).toBeCloseTo(40, 0);
  expect(moved.y - home.y).toBeCloseTo(120, 0);
  expect(moved.width).toBeCloseTo(home.width, 0);

  // Far beyond the corner: a piece of the image always stays inside the frame.
  for (let i = 0; i < 4; i++) {
    const image = await imageRect(page);
    await drag(page, { x: frame.x + 12, y: image.y - 20 }, 360, 300);
  }
  const far = await imageRect(page);
  expect(frame.x + frame.width - far.x).toBeGreaterThan(KEEP_VISIBLE_PX - 2);
  expect(frame.x + frame.width - far.x).toBeLessThan(KEEP_VISIBLE_PX + 4);
  expect(frame.y + frame.height - far.y).toBeGreaterThan(KEEP_VISIBLE_PX - 2);
  expect(frame.y + frame.height - far.y).toBeLessThan(KEEP_VISIBLE_PX + 4);

  await page.mouse.dblclick(frame.x + 12, frame.y + 60);
  const back = await imageRect(page);
  expect(back.x).toBeCloseTo(home.x, 0);
  expect(back.y).toBeCloseTo(home.y, 0);

  await page.waitForTimeout(TAP_SETTLED_MS);
  expect(await taps(page)).toEqual([]);
  expect(await pointerMessages(page)).toEqual([]);
});

test('a touch on the moved image reaches its pixel and a touch on the empty part reaches nothing', async ({
  page,
}) => {
  await openImage(page);
  await drag(page, await emptyPoint(page), 30, 140);
  const image = await imageRect(page);
  const frame = await frameRect(page);

  // Where the image was before: empty now.
  await page.mouse.click(frame.x + frame.width / 2, frame.y + 40);
  await page.waitForTimeout(TAP_SETTLED_MS);
  expect(await taps(page)).toEqual([]);

  await page.mouse.click(image.x + image.width / 4, image.y + image.height / 2);
  await expect.poll(async () => (await taps(page)).length).toBe(1);
  const [tap] = await taps(page);
  expect(tap).toMatchObject({ m: 1, button: 'LEFT', action: 'CLICK' });
  expect(Math.abs(Number(tap['u']) - 65535 / 4)).toBeLessThan(700);
  expect(Math.abs(Number(tap['v']) - 65535 / 2)).toBeLessThan(700);
});

test('the position survives the bottom keys coming and going', async ({ page }) => {
  await openImage(page);
  const home = await imageRect(page);
  await drag(page, await emptyPoint(page), 20, 250);
  expect((await imageRect(page)).y - home.y).toBeCloseTo(250, 0);
  // Then down to the last place the whole height allows, from the empty part above it.
  const tall = await frameRect(page);
  const last = tall.y + tall.height - KEEP_VISIBLE_PX - 5;
  await drag(
    page,
    { x: tall.x + tall.width / 2, y: tall.y + 20 },
    0,
    last - (await imageRect(page)).y,
  );
  const moved = await imageRect(page);
  expect(moved.y).toBeCloseTo(last, 0);

  // With the keys on the page the frame is shorter: the image is held inside it.
  await page.getByRole('button', { name: 'Mostrar as teclas' }).click();
  await page.waitForTimeout(KEYS_SETTLED_MS);
  const [frame, held] = [await frameRect(page), await imageRect(page)];
  expect(held.x).toBeCloseTo(moved.x, 0);
  expect(held.y).toBeLessThan(moved.y);
  expect(frame.y + frame.height - held.y).toBeGreaterThan(KEEP_VISIBLE_PX - 2);

  await page.locator('app-pc-bottom-keys .toggle').click();
  await page.waitForTimeout(KEYS_SETTLED_MS);
  const back = await imageRect(page);
  expect(back.x).toBeCloseTo(moved.x, 0);
  expect(back.y).toBeCloseTo(moved.y, 0);
});

test('two fingers on the image still scroll the PC; from the empty part they move the image', async ({
  page,
}) => {
  await openImage(page);
  const home = await imageRect(page);
  const at = (x: number, y: number) => ({ x: home.x + x, y: home.y + y });

  await twoFingers(page, [at(100, 60), at(200, 60)], [at(100, 130), at(200, 130)]);
  await expect.poll(async () => (await pointerMessages(page)).length).toBeGreaterThan(0);
  expect((await imageRect(page)).y).toBeCloseTo(home.y, 0);

  // One finger on the image and one below it: the image goes along and the PC gets nothing.
  await page.waitForTimeout(KEYS_SETTLED_MS);
  const sent = (await pointerMessages(page)).length;
  const below = home.height + 40;
  await twoFingers(page, [at(100, 100), at(200, below)], [at(100, 170), at(200, below + 70)]);
  expect((await imageRect(page)).y - home.y).toBeCloseTo(70, 0);

  // Opening the fingers on the empty part zooms there.
  const low = home.height + 180;
  await twoFingers(page, [at(130, low), at(230, low)], [at(80, low), at(280, low)]);
  expect((await imageRect(page)).width / home.width).toBeCloseTo(2, 1);
  await page.waitForTimeout(TAP_SETTLED_MS);
  expect((await pointerMessages(page)).length).toBe(sent);
  expect(await taps(page)).toEqual([]);
});

test('in touchpad mode the empty part is touchpad too and the image stays in its place', async ({
  page,
}) => {
  await openImage(page);
  const home = await imageRect(page);
  await drag(page, await emptyPoint(page), 25, 100);
  const moved = await imageRect(page);
  expect(moved.y - home.y).toBeCloseTo(100, 0);
  expect(await pointerMessages(page)).toEqual([]);

  const touchpad = page.getByRole('button', { name: 'Touchpad' });
  await touchpad.click();
  await drag(page, await emptyPoint(page), 25, 60);
  await expect.poll(async () => (await pointerMessages(page)).length).toBeGreaterThan(0);
  expect(await imageRect(page)).toEqual(moved);

  // The way to the image is direct touch: two taps on the empty part bring it back.
  await touchpad.click();
  await page.mouse.dblclick(home.x + home.width / 2, home.y + 20);
  expect((await imageRect(page)).y).toBeCloseTo(home.y, 0);
});

test('a two-finger tap is a right click, and a double tap on the enlarged image brings it back', async ({
  page,
}) => {
  await openImage(page);
  const home = await imageRect(page);
  const at = (x: number, y: number) => ({ x: home.x + x, y: home.y + y });

  const still = [at(100, 100), at(200, 100)] as const;
  await twoFingers(page, still, still);
  await expect.poll(async () => (await taps(page)).length).toBe(1);
  expect((await taps(page))[0]).toMatchObject({ button: 'RIGHT', action: 'CLICK' });

  await twoFingers(page, still, [at(50, 100), at(250, 100)]);
  expect((await imageRect(page)).width / home.width).toBeCloseTo(2, 1);
  await page.mouse.dblclick(home.x + 150, home.y + 100);
  expect((await imageRect(page)).width).toBeCloseTo(home.width, 0);
  await page.waitForTimeout(TAP_SETTLED_MS);
  expect(await taps(page)).toHaveLength(1);
});

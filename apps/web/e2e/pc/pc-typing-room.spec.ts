import { join } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { coverWindow, installFakeKeyboard } from './fake-keyboard';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';
/** Each window with the height a phone keyboard takes in it. */
const SIZES = [
  { width: 360, height: 740, keyboard: 320 },
  { width: 412, height: 915, keyboard: 340 },
] as const;
type Size = (typeof SIZES)[number];
const TABS = { mouse: '/pc', screen: '/pc/tela' } as const;
type Tab = keyof typeof TABS;
const PARTS = {
  header: '.head',
  switcher: '.seg',
  frame: 'app-pc-mouse-page .pad, app-pc-screen-page .frame',
  keys: 'app-pc-bottom-keys.bottom',
  arrow: 'app-pc-bottom-keys.bottom .toggle',
  bar: 'app-pc-action-bar',
  image: 'app-pc-screen-page canvas',
  controls: 'app-pc-screen-page .corner',
  text: '.echo',
} as const;
type Part = keyof typeof PARTS;
interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
const MONITORS = [
  { id: 1, primary: true, width: 1920, height: 1080 },
  { id: 2, primary: false, width: 1920, height: 1080, x: 1920 },
  { id: 3, primary: false, width: 1920, height: 1080, x: 3840 },
];

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = {
    ...pc.status,
    capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1', 'pc.key.v2', 'pc.text.v2'],
  };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page, { caps: ['pc.tap.v1'] });
  await installFakeKeyboard(page);
});

/** The box of every part on show. */
const boxes = (page: Page): Promise<Partial<Record<Part, Box>>> =>
  page.evaluate((parts) => {
    const found: Record<string, Box> = {};
    for (const [name, selector] of Object.entries(parts)) {
      const shown = [...document.querySelectorAll(selector)].find(
        (element) => element.getClientRects().length > 0,
      );
      if (!shown) continue;
      const { x, y, width, height } = shown.getBoundingClientRect();
      found[name] = { x, y, width, height };
    }
    return found;
  }, PARTS);
const bottomOf = (box: Box) => box.y + box.height;
const away = (page: Page) => page.locator('.pc.switch-away');
const arrow = (page: Page) => page.locator(PARTS.arrow);
const field = (page: Page) => page.getByLabel('Digitar no PC').filter({ visible: true });

async function open(page: Page, tab: Tab, keysOpen: boolean): Promise<void> {
  await page.goto(TABS[tab]);
  await expect(arrow(page)).toBeVisible({ timeout: 15_000 });
  if (tab === 'screen') {
    await injectRtcScreenMonitors(page, MONITORS);
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator(PARTS.image)).toBeVisible();
  }
  if ((await arrow(page).getAttribute('aria-expanded')) !== String(keysOpen))
    await arrow(page).click();
  await expect(arrow(page)).toHaveAttribute('aria-expanded', String(keysOpen));
  await calm(page);
}

const calm = async (page: Page) => {
  await settle(page);
  await afterFrames(page, 4);
};

/** Chromium does not resize a window in full screen: there only the page gets the new height, and stays in full screen. */
async function resizeInFullScreen(page: Page, width: number, height: number): Promise<void> {
  const deviceScaleFactor = await page.evaluate(() => window.devicePixelRatio);
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor,
    mobile: true,
  });
}

/** The phone keyboard comes up (or goes): on Android the window shrinks, on the iPhone the keyboard covers its end. */
async function phoneKeyboard(
  page: Page,
  info: TestInfo,
  size: { readonly width: number; readonly height: number; readonly keyboard: number },
  up: boolean,
): Promise<void> {
  const taken = up ? size.keyboard : 0;
  if (info.project.name === 's23-fe') {
    const height = size.height - taken;
    if (await page.evaluate(() => document.fullscreenElement !== null))
      await resizeInFullScreen(page, size.width, height);
    else await page.setViewportSize({ width: size.width, height });
    await expect.poll(() => page.evaluate(() => window.innerHeight)).toBe(height);
    await coverWindow(page, 0);
  } else await coverWindow(page, taken);
  await calm(page);
}

async function startTyping(page: Page, info: TestInfo, size: Size): Promise<void> {
  // With the row put away its key is not on the page: the field takes the focus as it does from that key.
  const key = page.locator('app-pc-bottom-keys [data-key="keyboard"]');
  if ((await arrow(page).getAttribute('aria-expanded')) === 'true') await key.click();
  else await field(page).focus();
  await expect(field(page)).toBeFocused();
  await phoneKeyboard(page, info, size, true);
}

for (const tab of ['mouse', 'screen'] as const) {
  for (const size of SIZES) {
    for (const keysOpen of [true, false]) {
      const name = `${tab} at ${size.width}x${size.height} (keys ${keysOpen ? 'open' : 'closed'})`;
      test(`typing takes the room of the switch and of the bottom keys, ${name}`, async ({
        page,
      }, info) => {
        await page.setViewportSize(size);
        await open(page, tab, keysOpen);
        const rest = await boxes(page);
        await startTyping(page, info, size);

        await expect(away(page)).toHaveCount(1);
        await expect(page.locator('.seg')).toHaveCSS('opacity', '0');
        await expect(page.locator(PARTS.keys)).toBeHidden();
        const typing = await boxes(page);
        info.annotations.push({
          type: 'frame',
          description: `${rest.frame!.height} px at rest, ${typing.frame!.height} px typing`,
        });
        // The frame starts where the switch was, and ends at the keyboard or at the bar over it.
        const visibleBottom = size.height - size.keyboard;
        expect(typing.header).toEqual(rest.header);
        expect(typing.frame!.y).toBeCloseTo(rest.switcher!.y, 0);
        const end = tab === 'mouse' ? typing.text!.y : visibleBottom;
        expect(end - bottomOf(typing.frame!)).toBeGreaterThanOrEqual(0);
        expect(end - bottomOf(typing.frame!)).toBeLessThanOrEqual(12);

        await page.keyboard.type('Bom dia');
        await expect(page.locator('.echo-line')).toHaveText('Bom dia');
        await expect(field(page)).toBeFocused();
        await expect(away(page)).toHaveCount(1);

        await phoneKeyboard(page, info, size, false);
        await expect(field(page)).not.toBeFocused();
        await expect(away(page)).toHaveCount(0);
        await expect(arrow(page)).toHaveAttribute('aria-expanded', String(keysOpen));
        await calm(page);
        expect(await boxes(page)).toEqual(rest);
      });
    }
  }
}

for (const tab of ['mouse', 'screen'] as const)
  test(`the menu brings the switch back while the phone types, ${tab}`, async ({ page }, info) => {
    await page.setViewportSize(SIZES[1]);
    await open(page, tab, true);
    await startTyping(page, info, SIZES[1]);
    await expect(away(page)).toHaveCount(1);
    await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Mais opções' })).toBeVisible();
    await expect(away(page)).toHaveCount(0);
  });

/** Two fingers over the top of the image go from `from` to `to` px away from its middle, each to its side. */
const pinch = (page: Page, from: number, to: number) =>
  page.locator('app-pc-screen-page .frame').evaluate(
    (area, { from, to }) => {
      const { x, y, width } = area.getBoundingClientRect();
      const fire = (type: string, pointerId: number, dx: number) =>
        area.dispatchEvent(
          new PointerEvent(type, {
            pointerId,
            clientX: x + width / 2 + dx,
            clientY: y + 20,
            bubbles: true,
            cancelable: true,
          }),
        );
      // These fingers are not real: there is nothing to capture.
      (area as HTMLElement).setPointerCapture = () => undefined;
      const steps = 8;
      fire('pointerdown', 1, -from);
      fire('pointerdown', 2, from);
      for (let step = 1; step <= steps; step++) {
        const away = from + ((to - from) * step) / steps;
        fire('pointermove', 1, -away);
        fire('pointermove', 2, away);
      }
      fire('pointerup', 1, -to);
      fire('pointerup', 2, to);
    },
    { from, to },
  );

/** Where the PC cursor is painted. */
const cursorTop = async (page: Page) =>
  (await page.locator('app-pc-screen-page .cursor').boundingBox())!.y;

/** Enlarges the image and puts the PC cursor where the phone keyboard will be. */
async function zoomWithCursorLow(page: Page, size: Size) {
  await page.setViewportSize(size);
  await open(page, 'screen', false);
  const frame = (await boxes(page)).frame!;
  await pinch(page, 30, 110);
  await calm(page);
  const zoomed = (await boxes(page)).image!;
  expect(zoomed.width).toBeGreaterThan(frame.width * 2);
  // The person clicked low on the frame, where the keyboard will be.
  const share = (size.height - size.keyboard + 60 - zoomed.y) / zoomed.height;
  expect(share).toBeLessThan(1);
  await page.evaluate(
    (y) =>
      (window as unknown as { __rtcSendScreen(data: unknown): void }).__rtcSendScreen(
        JSON.stringify({ k: 's.cur', x: 960, y }),
      ),
    Math.round(share * 1080),
  );
  await afterFrames(page, 3);
  const before = await cursorTop(page);
  expect(before).toBeGreaterThan(size.height - size.keyboard);
  return { zoomed, before };
}

for (const size of SIZES) {
  test(`the image keeps its zoom and the place of the PC cursor stays in sight at ${size.width}x${size.height}`, async ({
    page,
  }, info) => {
    const { zoomed, before } = await zoomWithCursorLow(page, size);
    await startTyping(page, info, size);
    await page.keyboard.type('Bom dia');
    await expect(page.locator('.echo-line')).toHaveText('Bom dia');
    await calm(page);
    const typing = await boxes(page);
    expect(typing.image!.width).toBeCloseTo(zoomed.width, 0);
    const spot = await cursorTop(page);
    expect(spot).toBeGreaterThan(typing.frame!.y);
    // In sight above the keyboard, and above the line with the text too.
    expect(spot).toBeLessThan(typing.text!.y);
    expect(bottomOf(typing.text!)).toBeLessThanOrEqual(typing.controls!.y);

    await phoneKeyboard(page, info, size, false);
    await calm(page);
    expect((await boxes(page)).image).toEqual(zoomed);
    expect(await cursorTop(page)).toBeCloseTo(before, 0);
  });

  test(`the image is back in its place when its zoom ends while the phone types at ${size.width}x${size.height}`, async ({
    page,
  }, info) => {
    await zoomWithCursorLow(page, size);
    await startTyping(page, info, size);
    const { frame, image } = await boxes(page);
    expect(image!.y).toBeLessThan(frame!.y - 40);
    await pinch(page, 110, 20);
    await calm(page);
    const after = await boxes(page);
    expect(after.image!.width).toBeCloseTo(after.frame!.width - 2, 0);
    // The normal size fits above the text: nothing is left to raise.
    expect(after.image!.y).toBeCloseTo(after.frame!.y + 1, 0);
  });
}

for (const { name, width, height, full } of [
  { name: 'full screen', width: 412, height: 915, full: true },
  { name: 'sideways', width: 740, height: 360, full: false },
])
  test(`the text being typed never lies over the image controls (${name})`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(TABS.screen);
    await expect(arrow(page)).toBeVisible({ timeout: 15_000 });
    await injectRtcScreenMonitors(page, MONITORS);
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator(PARTS.image)).toBeVisible();
    if (full) {
      await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
      await page.getByRole('button', { name: 'Tela Cheia', exact: true }).click();
      await expect(page.locator('app-pc-screen-page .shell')).toHaveClass(/full/);
    }
    await field(page).focus();
    await page.keyboard.type('Bom dia, segue o relatório de ontem com a planilha nova e as notas');
    await expect(page.locator('.echo-line')).toHaveText(/notas$/);
    await calm(page);
    const { text, controls } = await boxes(page);
    const apart = bottomOf(text!) <= controls!.y || text!.x + text!.width <= controls!.x;
    expect(apart, JSON.stringify({ text, controls })).toBe(true);
  });

const LONG = 'Bom dia, segue o relatório de ontem com a planilha nova e as notas da reunião';
/** The keyboard of a wide window is a real one: it covers nothing. */
const ROOMS = [
  { name: 'phone', width: 360, height: 640, keyboard: 280, full: false },
  { name: 'tall phone', width: 412, height: 915, keyboard: 340, full: false },
  { name: 'wide', width: 1280, height: 800, keyboard: 0, full: false },
  { name: 'phone, full screen', width: 360, height: 640, keyboard: 280, full: true },
  { name: 'tall phone, full screen', width: 412, height: 915, keyboard: 340, full: true },
  { name: 'wide, full screen', width: 1280, height: 800, keyboard: 0, full: true },
  { name: 'sideways', width: 740, height: 360, keyboard: 0, full: false },
] as const;

/** The space around the box of the text inside the image, and around its letters inside the box. */
const textRoom = (page: Page) =>
  page.evaluate((frameOf) => {
    const box = (selector: string) =>
      [...document.querySelectorAll(selector)]
        .find((element) => element.getClientRects().length > 0)!
        .getBoundingClientRect();
    const [frame, text, line, paste, caret] = [
      frameOf,
      '.echo',
      '.echo-line',
      '.echo-paste',
      '.echo-caret',
    ].map(box);
    return {
      left: text.left - frame.left,
      right: frame.right - text.right,
      bottom: Math.min(frame.bottom, window.visualViewport!.height) - text.bottom,
      lettersLeft: line.left - text.left,
      lettersRight: paste.left - line.right,
      endInSight: caret.right <= line.right + 0.5 && caret.left >= line.left,
      pasteInside: Math.abs(paste.right - text.right),
    };
  }, 'app-pc-screen-page .frame');

for (const { name, width, height, keyboard, full } of ROOMS)
  test(`the typed text keeps room from the image and from its own box (${name})`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto(TABS.screen);
    await expect(arrow(page)).toBeVisible({ timeout: 15_000 });
    await injectRtcScreenMonitors(page, MONITORS.slice(0, 1));
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator(PARTS.image)).toBeVisible();
    if (full) {
      await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
      await page.getByRole('button', { name: 'Tela Cheia', exact: true }).click();
      await expect(page.locator('app-pc-screen-page .shell')).toHaveClass(/full/);
    }
    await field(page).focus();
    const look = async (where: string) => {
      if (full) await expect(page.locator('app-pc-screen-page .shell')).toHaveClass(/full/);
      const room = await textRoom(page);
      for (const side of ['left', 'right', 'bottom'] as const)
        expect(room[side], `${where}: ${side} of the box`).toBeGreaterThanOrEqual(7.5);
      for (const side of ['lettersLeft', 'lettersRight'] as const)
        expect(room[side], `${where}: ${side}`).toBeGreaterThanOrEqual(15.5);
      expect(room.endInSight, `${where}: the end of the text`).toBe(true);
      expect(room.pasteInside, `${where}: the paste button`).toBeLessThanOrEqual(0.5);
    };
    await page.keyboard.type('Bom dia');
    await expect(page.locator('.echo-line')).toHaveText('Bom dia');
    await calm(page);
    await look('short');
    await page.keyboard.type(LONG);
    await expect(page.locator('.echo-line')).toHaveText(/reunião$/);
    await calm(page);
    await look('long');
    if (keyboard > 0) {
      await phoneKeyboard(page, info, { width, height, keyboard }, true);
      await page.keyboard.type('!');
      await expect(page.locator('.echo-line')).toHaveText(/!$/);
      await calm(page);
      await look('with the phone keyboard');
    }
  });

for (const size of SIZES)
  for (const colorScheme of ['light', 'dark'] as const)
    test(`pictures while typing at ${size.width}x${size.height} (${colorScheme})`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme });
      for (const tab of ['mouse', 'screen'] as const) {
        await page.setViewportSize(size);
        await open(page, tab, true);
        await startTyping(page, info, size);
        await page.keyboard.type('Bom dia');
        await expect(page.locator('.echo-line')).toHaveText('Bom dia');
        await screenshot(
          page,
          join(SHOTS, `typing-room-${info.project.name}-${size.width}-${colorScheme}-${tab}.png`),
        );
      }
    });

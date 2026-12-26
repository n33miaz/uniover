import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc, rtcLog } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';
const SIZES = [
  { width: 360, height: 740 },
  { width: 412, height: 915 },
] as const;
const TABS = { mouse: '/pc', screen: '/pc/tela' } as const;
type Tab = keyof typeof TABS;
const PARTS = {
  header: '.head',
  switcher: '.seg',
  frame: 'app-pc-mouse-page .pad, app-pc-screen-page .frame',
  keys: 'app-pc-bottom-keys',
  arrow: 'app-pc-bottom-keys .toggle',
  image: 'app-pc-screen-page canvas',
} as const;
type Part = keyof typeof PARTS;
interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}
type Boxes = Partial<Record<Part, Box>>;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'] };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page, { caps: ['pc.tap.v1'] });
});

/** The box of every part on show. */
const boxes = (page: Page): Promise<Boxes> =>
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

async function open(page: Page, tab: Tab, touchpad = true): Promise<Boxes> {
  await page.goto(TABS[tab]);
  await expect(page.locator('.seg')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.head .status')).toHaveAttribute('data-transport', 'direct');
  if (tab === 'screen') {
    await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator(PARTS.image)).toBeVisible();
    const mouse = page.locator('app-pc-screen-page .corner .mouse');
    if (touchpad) await mouse.click();
    await expect(mouse).toHaveAttribute('aria-pressed', String(touchpad));
  }
  await page.mouse.move(1, 1);
  await settle(page);
  await afterFrames(page, 3);
  return boxes(page);
}

const away = (page: Page) => page.locator('.pc.switch-away');

/** What the pointer of the PC walked in all, by every message it got. */
const walked = async (page: Page) => {
  const last = ((await rtcLog(page))?.pointer ?? []).filter((one) => one['k'] === 'ptr').at(-1);
  return last ? { x: Number(last['x']), y: Number(last['y']) } : { x: 0, y: 0 };
};

/** Looks at every painted frame from now on; the result has the different boxes each part had, in order. */
const watch = (page: Page) =>
  page.evaluate((parts) => {
    const seen: Record<string, string[]> = {};
    const log = { on: true, seen };
    (window as unknown as { __watch: typeof log }).__watch = log;
    const look = () => {
      for (const [name, selector] of Object.entries(parts)) {
        const shown = [...document.querySelectorAll(selector)].find(
          (element) => element.getClientRects().length > 0,
        );
        if (!shown) continue;
        const { x, y, width, height } = shown.getBoundingClientRect();
        const box = [x, y, width, height].map((side) => Math.round(side * 2) / 2).join(' ');
        const list = (seen[name] ??= []);
        if (list.at(-1) !== box) list.push(box);
      }
      if (log.on) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  }, PARTS);
const watched = (page: Page): Promise<Record<Part, string[]>> =>
  page.evaluate(() => {
    const log = (window as unknown as { __watch: { on: boolean; seen: never } }).__watch;
    log.on = false;
    return log.seen;
  });

const middle = ({ x, y, width, height }: Box) => ({ x: x + width / 2, y: y + height / 2 });

for (const tab of ['mouse', 'screen'] as const) {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    for (const { width, height } of SIZES) {
      const name = `${tab} at ${width}x${height} (motion: ${reducedMotion})`;

      test(`a drag gives the room of the switch to the frame, ${name}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ reducedMotion });
        const rest = await open(page, tab);
        const room = rest.frame!.y - rest.switcher!.y;
        expect(room).toBeGreaterThan(44);
        const start = middle(rest.frame!);
        await watch(page);

        await page.mouse.move(start.x, start.y);
        await page.mouse.down();
        await page.mouse.move(start.x + 20, start.y - 12, { steps: 2 });
        await expect(away(page)).toHaveCount(1);
        // Goes on over the change of size and the slide.
        await page.mouse.move(start.x + 70, start.y - 60, { steps: 12 });
        await settle(page);
        await page.mouse.move(start.x + 90, start.y - 75, { steps: 4 });
        const during = await boxes(page);
        test.info().annotations.push({
          type: 'touch area',
          description: `${rest.frame!.height} px at rest, ${during.frame!.height} px in a drag`,
        });
        expect(during.frame!.y).toBeCloseTo(rest.switcher!.y, 0);
        expect(during.frame!.height).toBeCloseTo(rest.frame!.height + room, 0);
        await expect(page.locator('.seg')).toHaveCSS('opacity', '0');
        // The room belongs to the area: a finger there does not reach the switch.
        const top = await page.evaluate(
          ({ x, y }) => document.elementFromPoint(x, y)?.closest('.pc-frame') !== null,
          { x: start.x, y: rest.switcher!.y + 20 },
        );
        expect(top).toBe(true);

        await page.mouse.up();
        await expect(away(page)).toHaveCount(0);
        await settle(page);
        await afterFrames(page, 3);
        expect(await boxes(page)).toEqual(rest);
        await expect(page.locator('.seg')).toHaveCSS('opacity', '1');
        await expect.poll(() => walked(page)).toEqual({ x: 90, y: -75 });

        const seen = await watched(page);
        // Header, keys and image never move; the frame has two sizes and nothing in between.
        for (const part of ['header', 'keys', 'arrow'] as const)
          expect(seen[part], part).toHaveLength(1);
        if (tab === 'screen') expect(seen.image, 'image').toHaveLength(1);
        expect(seen.frame, 'frame').toHaveLength(3);
        if (reducedMotion === 'reduce') expect(seen.switcher.length).toBeLessThanOrEqual(3);
        else expect(seen.switcher.length).toBeGreaterThan(3);
      });

      test(`a tap leaves everything where it is, ${name}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        await page.emulateMedia({ reducedMotion });
        const rest = await open(page, tab);
        const at = middle(rest.frame!);
        await watch(page);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.mouse.move(at.x + 3, at.y + 2);
        await page.mouse.up();
        await afterFrames(page, 10);
        const seen = await watched(page);
        for (const part of Object.keys(rest) as Part[]) expect(seen[part], part).toHaveLength(1);
        await expect(away(page)).toHaveCount(0);
      });
    }
  }
}

test('direct touch on the image leaves the switch in its place', async ({ page }) => {
  const rest = await open(page, 'screen', false);
  const at = middle(rest.frame!);
  await watch(page);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 60, at.y + 40, { steps: 6 });
  await afterFrames(page, 6);
  await page.mouse.up();
  await afterFrames(page, 6);
  const seen = await watched(page);
  for (const part of ['switcher', 'frame'] as const) expect(seen[part], part).toHaveLength(1);
});

for (const { width, height } of SIZES)
  test(`with the touchpad on, a finger that lands anywhere in the green moves the mouse at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const { frame, image, arrow } = await open(page, 'screen');
    const right = frame!.x + frame!.width;
    const bottom = frame!.y + frame!.height;
    const across = frame!.x + frame!.width / 2;
    /** As near the border as the round corners let. */
    const spots = {
      'top left corner': [frame!.x + 10, frame!.y + 10],
      'top right corner': [right - 10, frame!.y + 10],
      'on the image': [across, image!.y + image!.height / 2],
      'under the image': [across, image!.y + image!.height + 6],
      'left side': [frame!.x + 2, (image!.y + image!.height + bottom) / 2],
      'right side': [right - 2, (image!.y + image!.height + bottom) / 2],
      'bottom edge': [across, bottom - 2],
      'beside the arrow': [arrow!.x + arrow!.width + 6, bottom - 12],
    } as const;
    let x = 0;
    for (const [where, [fromX, fromY]] of Object.entries(spots)) {
      const step = fromX < across ? 30 : -30;
      await page.mouse.move(fromX, fromY);
      await page.mouse.down();
      await page.mouse.move(fromX + step, fromY, { steps: 3 });
      await page.mouse.up();
      x += step;
      await expect.poll(() => walked(page), where).toEqual({ x, y: 0 });
      // The next spot is measured with the switch in its place.
      await expect(away(page)).toHaveCount(0);
    }
    expect((await boxes(page)).image, 'the image stays').toEqual(image);
  });

test('the image zoomed and moved by the person stays where it was', async ({ page }) => {
  const rest = await open(page, 'screen', false);
  const mouse = page.locator('app-pc-screen-page .corner .mouse');
  // In direct touch a finger on the empty part moves the image down, past the middle of the frame.
  const empty = { x: rest.frame!.x + 30, y: rest.image!.y + rest.image!.height + 60 };
  await page.mouse.move(empty.x, empty.y);
  await page.mouse.down();
  await page.mouse.move(empty.x + 25, empty.y + 90, { steps: 6 });
  await page.mouse.up();
  await mouse.click();
  await afterFrames(page, 3);
  const moved = await boxes(page);
  expect(moved.image!.y).toBeGreaterThan(rest.image!.y + 50);
  await watch(page);
  const at = middle(moved.frame!);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 50, at.y, { steps: 6 });
  await expect(away(page)).toHaveCount(1);
  await settle(page);
  await page.mouse.up();
  await expect(away(page)).toHaveCount(0);
  await settle(page);
  await afterFrames(page, 3);
  expect((await watched(page)).image).toHaveLength(1);
});

test('the keyboard passes over the hidden switch, and a focus that gets there brings it back', async ({
  page,
}) => {
  const rest = await open(page, 'mouse');
  const at = middle(rest.frame!);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  await page.mouse.move(at.x + 50, at.y, { steps: 4 });
  await expect(away(page)).toHaveCount(1);
  for (const link of await page.locator('.seg a').all())
    await expect(link).toHaveAttribute('tabindex', '-1');
  // Still in the accessibility tree, by its role and name.
  await expect(page.getByRole('navigation', { name: 'Mouse ou tela' })).toHaveCount(1);
  await page.locator('.seg a').first().focus();
  await expect(away(page)).toHaveCount(0);
  expect((await boxes(page)).frame).toEqual(rest.frame);
  await page.mouse.up();
});

for (const { width, height } of SIZES)
  for (const colorScheme of ['light', 'dark'] as const)
    test(`pictures at rest and in a drag at ${width}x${height} (${colorScheme})`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme });
      for (const tab of ['mouse', 'screen'] as const) {
        const rest = await open(page, tab);
        const shot = (state: string) =>
          screenshot(
            page,
            join(SHOTS, `switch-${info.project.name}-${width}-${colorScheme}-${tab}-${state}.png`),
          );
        await shot('rest');
        const at = middle(rest.frame!);
        await page.mouse.move(at.x, at.y);
        await page.mouse.down();
        await page.mouse.move(at.x + 50, at.y, { steps: 4 });
        await expect(away(page)).toHaveCount(1);
        await settle(page);
        await shot('drag');
        await page.mouse.up();
      }
    });

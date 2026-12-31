import { join } from 'node:path';
import type { Locator, Page, TestInfo } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames, settle, smallTargets } from '../screens/screen-helpers';
import { sampleColors, shoot } from '../tv/pixels';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { coverWindow, installFakeKeyboard } from './fake-keyboard';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc, rtcLog } from './rtc-fake';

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

/** Every element both tabs have. A new one enters with one line. */
const COMMON = {
  header: '.head',
  back: '.head .back',
  menu: '.head .bare',
  name: '.head .title',
  state: '.head .status',
  power: '.head .power',
  switcher: '.seg',
  'switcher mouse': '.seg a:first-child',
  'switcher screen': '.seg a:last-child',
  frame: `${AREA.mouse}, ${AREA.screen}`,
  'row of keys': 'app-pc-bottom-keys',
  bar: 'app-pc-bottom-keys .pill',
  arrow: 'app-pc-bottom-keys .toggle',
  keyboard: 'app-pc-bottom-keys [data-key="keyboard"]',
  arrows: 'app-pc-bottom-keys [data-key="arrows"]',
  shortcuts: 'app-pc-bottom-keys [data-key="shortcuts"]',
  media: 'app-pc-bottom-keys [data-key="media"]',
  clipboard: 'app-pc-bottom-keys [data-key="clipboard"]',
  'live text': '.echo',
} as const;
type Common = keyof typeof COMMON;
/** While typing the row of keys is away in both tabs, and the Mouse has its action bar, which the Screen does not have. */
const NOT_WHILE_TYPING: readonly Common[] = [
  'frame',
  'row of keys',
  'bar',
  'arrow',
  'keyboard',
  'arrows',
  'shortcuts',
  'media',
  'clipboard',
];
/** Between the typed text and each side of the image (`--space-2`). */
const TEXT_ROOM = 8;
const SIDES = ['x', 'y', 'width', 'height'] as const;
/** What the two tabs have in common in an element: its box and how round its corners are. */
const SHAPE = [...SIDES, 'radius'] as const;
type Boxes = Partial<Record<Common, Record<(typeof SHAPE)[number], number>>>;

/** The box and the corner of every common element on show. */
const commonBoxes = (page: Page): Promise<Boxes> =>
  page.evaluate((list) => {
    const found: Record<string, Record<'x' | 'y' | 'width' | 'height' | 'radius', number>> = {};
    for (const [name, selector] of Object.entries(list)) {
      const shown = [...document.querySelectorAll(selector)].filter(
        (element) => element.getClientRects().length > 0,
      );
      if (shown.length > 1) throw new Error(`${name}: ${shown.length} elements on show`);
      if (shown.length === 0) continue;
      const { x, y, width, height } = shown[0].getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(shown[0]).borderTopLeftRadius);
      found[name] = { x, y, width, height, radius };
    }
    return found;
  }, COMMON);

/** Fails, naming the element and the side, where the two tabs are more than 1 px apart. */
function expectSameBoxes(mouse: Boxes, screen: Boxes, names: readonly Common[]): void {
  const apart: string[] = [];
  for (const name of names) {
    const [left, right] = [mouse[name], screen[name]];
    if (!left || !right) apart.push(`${name}: mouse ${!!left}, screen ${!!right}`);
    else
      for (const side of SHAPE)
        if (Math.abs(left[side] - right[side]) > 1)
          apart.push(`${name} ${side}: mouse ${left[side]}, screen ${right[side]}`);
  }
  expect(apart).toEqual([]);
}

for (const { width, height } of SIZES) {
  for (const colorScheme of SCHEMES) {
    test(`Mouse and Screen share one frame at ${width}x${height} (${colorScheme})`, async ({
      page,
    }, info) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const corners: string[] = [];
      for (const tab of ['mouse', 'screen'] as const) {
        await open(page, tab);
        await setKeys(page, true);
        const { frame, bar } = await commonBoxes(page);
        // The bar is exactly as wide as the area above it.
        expect(bar!.x).toBeCloseTo(frame!.x, 1);
        expect(bar!.width).toBeCloseTo(frame!.width, 1);
        await screenshot(
          page,
          join(SHOTS, `frame-${info.project.name}-${width}-${colorScheme}-${tab}.png`),
        );
        corners.push(
          await page.locator(AREA[tab]).evaluate((area) => getComputedStyle(area).borderRadius),
        );
        await setKeys(page, false);
        expect(await noSideScroll(page)).toBe(true);
      }
      expect(corners[1]).toBe(corners[0]);
    });
  }
}

for (const { width, height } of SIZES) {
  for (const state of ['open', 'closed', 'moving', 'typing'] as const) {
    test(`every common element has the same box in both tabs at ${width}x${height} (keys ${state})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      const seen: Boxes[] = [];
      for (const tab of ['mouse', 'screen'] as const) {
        await open(page, tab);
        await setKeys(page, state !== 'closed');
        if (state === 'typing') {
          await page.locator(COMMON.keyboard).click();
          await page.keyboard.type('Bom dia');
          await expect(page.locator('.echo-line')).toHaveText('Bom dia');
          await afterFrames(page, 3);
        }
        if (state === 'moving') {
          // Only with the touchpad on the fingers move the mouse on the Screen.
          if (tab === 'screen') await page.locator(`${AREA.screen} .corner .mouse`).click();
          const { x, y } = (await commonBoxes(page)).frame!;
          await page.mouse.move(x + 60, y + 60);
          await page.mouse.down();
          await page.mouse.move(x + 100, y + 80, { steps: 4 });
          await expect(page.locator('.pc.switch-away')).toHaveCount(1);
          await afterFrames(page, 3);
        }
        seen.push(await commonBoxes(page));
        if (state === 'moving') await page.mouse.up();
      }
      const names = (Object.keys(COMMON) as Common[]).filter((name) =>
        state === 'typing' ? !NOT_WHILE_TYPING.includes(name) : name !== 'live text',
      );
      const [mouse, screen] = seen;
      // The text lies over the image, one space inside its edges; on the Mouse it is a row as wide as the ones around it.
      if (state === 'typing') {
        screen['live text']!.x -= TEXT_ROOM;
        screen['live text']!.width += 2 * TEXT_ROOM;
      }
      expectSameBoxes(mouse, screen, names);
    });
  }
}

for (const { width, height } of SIZES) {
  test(`the frame is as far from the switch as from the row of keys at ${width}x${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const spaces: number[][] = [];
    for (const tab of ['mouse', 'screen'] as const) {
      await open(page, tab);
      await setKeys(page, true);
      const { header, switcher, frame, bar } = await commonBoxes(page);
      const above = frame!.y - (switcher!.y + switcher!.height);
      const below = bar!.y - (frame!.y + frame!.height);
      expect(above, tab).toBeGreaterThan(0);
      expect(Math.abs(above - below), `${tab}: ${above} above, ${below} below`).toBeLessThanOrEqual(
        1,
      );

      // With the row put away the frame ends as far from the bottom as the header is from the top.
      await setKeys(page, false);
      const { frame: tall } = await commonBoxes(page);
      const end = height - (tall!.y + tall!.height);
      expect(Math.abs(end - header!.y), `${tab}: ${end} under the frame`).toBeLessThanOrEqual(1);
      spaces.push([above, below, end, tall!.y - (switcher!.y + switcher!.height)]);
    }
    for (const [index, space] of spaces[0].entries())
      expect(spaces[1][index], `space ${index}`).toBeCloseTo(space, 1);
  });
}

/** What the two tabs keep in place while one gives way to the other. */
const STILL: readonly Common[] = ['header', 'switcher', 'frame', 'row of keys', 'bar', 'arrow'];

interface Frame {
  /** The boxes of every element of `STILL` on show: two for the frame while one tab fades over the other. */
  readonly boxes: Record<string, Record<(typeof SIDES)[number], number>[]>;
  /** How much of the Screen is seen, in %: 0 is all Mouse, 100 is all Screen. */
  readonly screen: number;
  /** Neither tab covers the area: what is behind both of them shows. */
  readonly bare: boolean;
  /** Something of the Screen is cut on the way. */
  readonly cut: boolean;
}

/** Goes to the other tab and looks at every painted frame until nothing moves any more. */
const watchChange = (page: Page, to: Tab): Promise<Frame[]> =>
  page.evaluate(
    async ({ selectors, tab, mouse }) => {
      const seen: Frame[] = [];
      const look = () => {
        const boxes: Frame['boxes'] = {};
        for (const [name, selector] of selectors)
          boxes[name] = [...document.querySelectorAll(selector)]
            .filter((element) => element.getClientRects().length > 0)
            .map((element) => {
              const { x, y, width, height } = element.getBoundingClientRect();
              return { x, y, width, height };
            });
        const layer = document.querySelector('.screen-layer')!;
        const style = getComputedStyle(layer);
        const layerOpacity = layer.getClientRects().length > 0 ? Number(style.opacity) : 0;
        // On the way in the empty look of the Mouse lies over the Screen.
        const veil = getComputedStyle(layer.querySelector('.frame')!, '::before');
        const veilOpacity = veil.content === 'none' ? 0 : Number(veil.opacity);
        seen.push({
          boxes,
          screen: layerOpacity * (1 - veilOpacity) * 100,
          bare: !document.querySelector(mouse)?.getClientRects().length && layerOpacity < 1,
          cut: style.clipPath !== 'none' || veil.clipPath !== 'none',
        });
      };
      const painted = () => new Promise((done) => requestAnimationFrame(done));
      const moving = () =>
        document
          .querySelector('app-pc-page')!
          .getAnimations({ subtree: true })
          .some((one) => one.effect?.getComputedTiming().iterations !== Infinity);
      const link = document.querySelector<HTMLElement>(tab)!;
      link.click();
      while (link.getAttribute('aria-current') !== 'page') {
        await painted();
        look();
      }
      do {
        await painted();
        look();
      } while (moving());
      return seen;
    },
    {
      selectors: STILL.map((name) => [name, COMMON[name]] as const),
      tab: COMMON[`switcher ${to}`],
      mouse: AREA.mouse,
    },
  );

for (const { width, height } of SIZES) {
  for (const reducedMotion of ['no-preference', 'reduce'] as const) {
    test(`changing tab moves nothing around the frame at ${width}x${height} (motion: ${reducedMotion})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ reducedMotion });
      await open(page, 'mouse');
      await setKeys(page, true);
      await open(page, 'screen');
      await setKeys(page, true);
      await settle(page);
      const rest = await commonBoxes(page);
      // A headless WebKit on a loaded runner can paint its next frame after the whole switch: a longer one is still seen.
      if (reducedMotion === 'no-preference') {
        await page.evaluate(() => document.documentElement.style.setProperty('--dur-base', '1s'));
        // The longer time also wakes the movement of the way in, already over: it ends before the first change.
        await settle(page);
      }
      for (const tab of ['mouse', 'screen', 'mouse'] as const) {
        const seen = await watchChange(page, tab);
        const apart = new Set<string>();
        for (const { boxes } of seen)
          for (const name of STILL) {
            if (boxes[name].length === 0) apart.add(`${name}: gone`);
            for (const box of boxes[name])
              for (const side of SIDES)
                if (Math.abs(box[side] - rest[name]![side]) > 1)
                  apart.add(`${name} ${side}: ${box[side]} and not ${rest[name]![side]}`);
          }
        expect([...apart], `to the ${tab}`).toEqual([]);

        expect(
          seen.filter(({ bare }) => bare),
          `both gone, to the ${tab}`,
        ).toEqual([]);
        expect(
          seen.filter(({ cut }) => cut),
          `cut, to the ${tab}`,
        ).toEqual([]);
        // One fade for both ways, which never goes back; none with reduced motion.
        const shares = seen.map(({ screen }) => screen);
        const between = shares.filter((share) => share > 0 && share < 100);
        if (reducedMotion === 'reduce') expect(between, `to the ${tab}`).toEqual([]);
        else expect(between.length, `to the ${tab}`).toBeGreaterThan(0);
        const onTheWay = shares.slice(shares.findIndex((share) => share === between[0]));
        const inOrder = [...onTheWay].sort((one, other) =>
          tab === 'mouse' ? other - one : one - other,
        );
        if (between.length > 0) expect(onTheWay, `to the ${tab}`).toEqual(inOrder);
        expect(shares.at(-1), `to the ${tab}`).toBe(tab === 'screen' ? 100 : 0);
      }
    });
  }
}

test('changing tab keeps the picture going and what is held stays held', async ({ page }) => {
  await open(page, 'screen');
  const log = async () => (await rtcLog(page))!;
  const sessions = (await log()).connections;
  await page.locator(AREA.screen).evaluate((frame) => {
    (window as never as { __canvas: Element }).__canvas = frame.querySelector('canvas')!;
  });
  const buttons = async () =>
    (await log()).input
      .filter((one) => one['t'] === 'pc.click.v1')
      .map((one) => JSON.stringify(one));
  const sheet = page.getByRole('dialog', { name: 'Atalhos' });
  const drag = sheet.getByRole('button', { name: 'Arrastar' });
  const lock = async (held: boolean) => {
    await setKeys(page, true);
    await page.locator(COMMON.shortcuts).click();
    // With the button held the sheet opens with the group already unfolded.
    if (held) await sheet.getByRole('button', { name: 'Janela', exact: true }).click();
    await expect(drag).toHaveAttribute('aria-pressed', String(!held));
    await drag.click();
    await expect(drag).toHaveAttribute('aria-pressed', String(held));
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(sheet).toHaveCount(0);
  };

  await page.locator(COMMON['switcher mouse']).click();
  await expect(page.locator(AREA.mouse)).toBeVisible();
  await lock(true);
  await expect(page.locator(AREA.mouse)).toHaveClass(/holding/);
  await watchChange(page, 'screen');
  await watchChange(page, 'mouse');
  await expect(page.locator(AREA.mouse)).toHaveClass(/holding/);
  await watchChange(page, 'screen');
  expect(await buttons()).toHaveLength(1);
  // The same picture, in the same session, from the first tab to the last.
  expect(
    await page
      .locator(`${AREA.screen} canvas`)
      .evaluate((canvas) => canvas === (window as never as { __canvas: Element }).__canvas),
  ).toBe(true);
  expect((await log()).connections).toBe(sessions);

  await lock(false);
  await expect.poll(buttons).toHaveLength(2);
});

type Spot = [number, number];

/** The green the touchpad puts over black, `strength` in %. */
const greenOnBlack = (page: Page, strength: number) =>
  page.evaluate((part) => {
    const probe = document.createElement('i');
    probe.style.color = 'var(--a-ok)';
    document.body.append(probe);
    const canvas = document.createElement('canvas').getContext('2d')!;
    canvas.fillStyle = getComputedStyle(probe).color;
    probe.remove();
    canvas.fillRect(0, 0, 1, 1);
    const [red, green, blue] = canvas.getImageData(0, 0, 1, 1).data;
    return [red, green, blue].map((value) => (value * part) / 100);
  }, strength);

/** How far the worst of the points is from the colour, in the 0 to 255 of one channel. */
async function worstOff(page: Page, info: TestInfo, points: Spot[], colour: number[]) {
  const seen = await sampleColors(page, await shoot(page, info), points);
  return Math.max(
    ...seen.map((pixel) => Math.max(...colour.map((want, at) => Math.abs(pixel[at] - want)))),
  );
}

/** Spots on the black of the frame: along its sides and as deep in its corners as the rounded border lets, none on the image or a key. */
const blackSpots = (page: Page): Promise<Spot[]> =>
  page.evaluate(() => {
    const box = (selector: string) =>
      document.querySelector(`app-pc-screen-page ${selector}`)!.getBoundingClientRect();
    const frame = box('.frame');
    const taken = ['canvas', '.corner'].map(box);
    const arrow = document.querySelector('app-pc-bottom-keys .toggle')?.getBoundingClientRect();
    if (arrow) taken.push(arrow);
    const deep = 11;
    const spots: [number, number][] = [];
    for (let step = 0; step <= 12; step++) {
      const x = frame.x + deep + ((frame.width - 2 * deep) * step) / 12;
      const y = frame.y + deep + ((frame.height - 2 * deep) * step) / 12;
      spots.push([x, frame.y + deep], [x, frame.bottom - deep], [x, frame.y + frame.height / 2]);
      spots.push([frame.x + deep, y], [frame.right - deep, y], [frame.x + frame.width / 2, y]);
    }
    return spots.filter(([x, y]) =>
      taken.every(
        (part) =>
          x < part.left - 3 || x > part.right + 3 || y < part.top - 3 || y > part.bottom + 3,
      ),
    );
  });

for (const { name, width, height, full } of [
  { name: 'portrait', width: 360, height: 740, full: false },
  { name: 'sideways', width: 740, height: 360, full: false },
  { name: 'full screen', width: 412, height: 915, full: true },
]) {
  test(`the touchpad colour fills the whole frame of the screen (${name})`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, 'screen');
    if (full) {
      await page.getByRole('button', { name: 'Mais opções' }).click();
      await page.getByRole('button', { name: 'Tela Cheia' }).click();
      await expect(page.locator('app-pc-screen-page .shell')).toHaveClass(/full/);
      await settle(page);
    }
    await afterFrames(page, 3);
    const mouse = page.locator('app-pc-screen-page .corner .mouse');
    await mouse.click();
    await expect(mouse).toHaveAttribute('aria-pressed', 'true');
    await page.mouse.move(1, 1);
    const green = await greenOnBlack(page, 18);

    const check = async (what: string, colour = green) => {
      await afterFrames(page, 3);
      const spots = await blackSpots(page);
      expect(spots.length, what).toBeGreaterThan(8);
      expect(await worstOff(page, info, spots, colour), what).toBeLessThanOrEqual(3);
    };
    await check('at rest');

    // The key is over the colour: its own soft fill is whole.
    const key = (await mouse.boundingBox())!;
    const own = await mouse.evaluate((button) => {
      const canvas = document.createElement('canvas').getContext('2d')!;
      canvas.fillStyle = getComputedStyle(button).backgroundColor;
      canvas.fillRect(0, 0, 1, 1);
      return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
    });
    // Between the drawing and the border of the circle, which fills the touch target.
    const rim: Spot[] = [[key.x + key.width / 2 - 15, key.y + key.height / 2]];
    expect(await worstOff(page, info, rim, own), 'the key').toBeLessThanOrEqual(3);

    // The black is touchpad too: a finger there leaves the image in its place.
    const image = page.locator('app-pc-screen-page canvas');
    const home = (await image.boundingBox())!;
    const dragBlack = async () => {
      const spots = await blackSpots(page);
      const [x, y] = spots[Math.floor(spots.length / 2)];
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 30, y + 30, { steps: 4 });
      await page.mouse.up();
      await afterFrames(page, 3);
      return (await image.boundingBox())!;
    };
    expect(await dragBlack()).toEqual(home);

    // In direct touch the same finger moves the image, and the colour stays where it was.
    await mouse.click();
    expect((await dragBlack()).x).toBeGreaterThan(home.x + 20);
    await mouse.click();
    await page.mouse.move(1, 1);
    await check('with the image moved');

    // A held touch, on the black as on the image: the same area, stronger.
    const [heldX, heldY] = (await blackSpots(page))[0];
    await page.mouse.move(heldX, heldY);
    await page.mouse.down();
    await expect(page.locator(AREA.screen)).toHaveClass(/holding/);
    await check('held', await greenOnBlack(page, 32));
    await page.mouse.up();
    await expect(page.locator(AREA.screen)).not.toHaveClass(/holding/);
    await check('let go');
  });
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
        if (tab === 'mouse') {
          // Only the action bar stands between the text and the phone keyboard, and neither covers the other.
          const bar = await boxOf(page.locator('app-pc-action-bar'));
          expect(row.bottom).toBeLessThanOrEqual(bar.y + 0.5);
          expect(bar.y - row.bottom).toBeLessThanOrEqual(24);
          expect(bar.bottom).toBeLessThanOrEqual(visibleBottom + 0.5);
        } else {
          await expect(page.locator('app-pc-bottom-keys.bottom')).toBeHidden();
          // The text keeps the height it has on the Mouse, where the action bar is under it.
          expect(visibleBottom - row.bottom).toBeLessThanOrEqual(124);
        }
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

/** Holds the animation frames the page asks for, so that the keyboard opens before the page takes its new height. */
const holdFrames = (page: Page) =>
  page.evaluate(() => {
    const real = window.requestAnimationFrame;
    const held: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (callback) => held.push(callback);
    (window as never as { __letFrames(): void }).__letFrames = () => {
      window.requestAnimationFrame = real;
      for (const callback of held) window.requestAnimationFrame(callback);
    };
  });
const letFrames = (page: Page) =>
  page.evaluate(() => (window as never as { __letFrames(): void }).__letFrames());

for (const { width, height, keyboard } of SIZES) {
  test(`screen at ${width}x${height}: the keys over the phone keyboard are in their place before anything is typed`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page, 'screen');
    await setKeys(page, true);
    await page.locator('app-pc-bottom-keys [data-key="keyboard"]').click();
    await expect(page.getByLabel('Digitar no PC').filter({ visible: true })).toBeFocused();
    await afterFrames(page, 4);
    await holdFrames(page);
    if (info.project.name === 's23-fe') {
      await page.setViewportSize({ width, height: height - keyboard });
      await coverWindow(page, 0);
    } else await coverWindow(page, keyboard);
    await letFrames(page);
    await afterFrames(page, 4);

    const visibleBottom = height - keyboard;
    const paste = page.locator('.echo-paste.floating');
    const keysBack = page.locator('.keys-back .toggle');
    // The paste button is at the end of the line, so it has the limit of the line, and it is never behind the keyboard.
    const above = visibleBottom - (await boxOf(paste)).bottom;
    expect(above).toBeGreaterThanOrEqual(-0.5);
    expect(above).toBeLessThanOrEqual(124);
    const idle = { paste: await boxOf(paste), keysBack: await boxOf(keysBack) };

    // A key measures again: nothing was left for it to put right.
    await page.keyboard.type('a');
    await expect(page.locator('.echo-line')).toHaveText('a');
    await afterFrames(page, 4);
    expect({ paste: await boxOf(paste), keysBack: await boxOf(keysBack) }).toEqual(idle);
  });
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
    // Both edges in one reading: for one frame the page has its new height and the rows still have the old rise, which
    // puts the text over the top of the window.
    await expect
      .poll(async () => {
        const { y, bottom } = await boxOf(page.locator('.echo'));
        return { above: Math.max(0, -y), behind: Math.max(0, bottom - (height - keyboard)) };
      })
      .toEqual({ above: 0, behind: 0 });
  });
}

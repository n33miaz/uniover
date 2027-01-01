import { join } from 'node:path';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames } from '../screens/screen-helpers';
import {
  AREA,
  type Boxes,
  COMMON,
  type Common,
  SHAPE,
  SHOTS,
  SIZES,
  commonBoxes,
  noSideScroll,
  open,
  setKeys,
  useOneFrame,
} from './pc-one-frame-setup';

useOneFrame();

const SCHEMES = ['light', 'dark'] as const;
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

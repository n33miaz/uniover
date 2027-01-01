import type { Page, TestInfo } from '@playwright/test';
import { expect, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { sampleColors, shoot } from '../tv/pixels';
import { AREA, SIZES, open, setKeys, useOneFrame } from './pc-one-frame-setup';

useOneFrame();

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

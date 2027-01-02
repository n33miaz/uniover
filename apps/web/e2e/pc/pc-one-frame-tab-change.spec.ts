import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import {
  AREA,
  COMMON,
  type Common,
  SIDES,
  SIZES,
  type Tab,
  commonBoxes,
  open,
  setKeys,
  useOneFrame,
} from './pc-one-frame-setup';
import { rtcLog } from './rtc-fake';

useOneFrame();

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

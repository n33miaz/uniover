import { join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames, smallTargets } from '../screens/screen-helpers';
import { coverWindow } from './fake-keyboard';
import { SHOTS, SIZES, noSideScroll, open, setKeys, useOneFrame } from './pc-one-frame-setup';

useOneFrame();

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

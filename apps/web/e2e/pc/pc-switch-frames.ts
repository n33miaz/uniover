import type { BrowserContext, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

export type Tab = 'mouse' | 'screen';

export async function mockPc(context: BrowserContext, page: Page): Promise<void> {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'] };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page, { caps: ['pc.tap.v1'] });
}

/** The tab with its touch area taking the mouse, everything still, and every movement of the switch paused as it starts. */
export async function openPaused(page: Page, tab: Tab) {
  await page.goto(tab === 'mouse' ? '/pc' : '/pc/tela');
  await expect(page.locator('.seg')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('.head .status')).toHaveAttribute('data-transport', 'direct');
  if (tab === 'screen') {
    await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator('app-pc-screen-page canvas')).toBeVisible();
    await page.locator('app-pc-screen-page .corner .mouse').click();
  }
  await page.mouse.move(1, 1);
  await settle(page);
  await afterFrames(page, 3);
  await page.evaluate(() => {
    const pc = document.querySelector('.pc')!;
    let away = pc.classList.contains('switch-away');
    new MutationObserver(() => {
      if (away === pc.classList.contains('switch-away')) return;
      away = !away;
      for (const animation of document.getAnimations()) animation.pause();
    }).observe(pc, { attributeFilter: ['class'] });
  });
  const head = (await page.locator('.head').boundingBox())!;
  const seg = (await page.locator('.seg').boundingBox())!;
  const frame = (await page.locator('.pc-frame:visible').first().boundingBox())!;
  const top = Math.ceil(head.y + head.height);
  return {
    top,
    seg,
    frame,
    /** How far the top edge of the area travels. */
    room: frame.y - seg.y,
    /** A column of the area that passes beside the switch. */
    column: Math.floor(seg.x) - 3,
  };
}

export type Scene = Awaited<ReturnType<typeof openPaused>>;

/** Puts every paused movement at this instant. */
export const seek = (page: Page, ms: number) =>
  page.evaluate(async (time) => {
    for (const animation of document.getAnimations()) {
      animation.pause();
      animation.currentTime = time;
    }
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, ms);

/**
 * Where the top edge of the area is painted: the first row under the header, in the column beside the switch, that stands
 * out from the page. In the dark theme only the border line does, so a movement that does not draw it gives `null`.
 */
export async function paintedEdge(page: Page, scene: Scene): Promise<number | null> {
  const height = Math.ceil(scene.frame.y - scene.top + 40);
  const shot = await screenshot(page, undefined, {
    clip: { x: scene.column, y: scene.top, width: 1, height },
  });
  return page.evaluate(
    async ({ png, top, css }) => {
      const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
      const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
      const canvas = new OffscreenCanvas(image.width, image.height);
      const paint = canvas.getContext('2d')!;
      paint.drawImage(image, 0, 0);
      const { data } = paint.getImageData(0, 0, 1, image.height);
      for (let row = 1; row < image.height; row++) {
        const distance = [0, 1, 2].reduce(
          (sum, side) => sum + Math.abs(data[row * 4 + side]! - data[side]!),
          0,
        );
        if (distance > 60) return top + (row * css) / image.height;
      }
      return null;
    },
    { png: shot.toString('base64'), top: scene.top, css: height },
  );
}

export const away = (page: Page) => page.locator('.pc.switch-away');

/** A finger that lands on the area and moves: the switch starts to leave. */
export async function drag(page: Page, scene: Scene): Promise<void> {
  const x = scene.frame.x + scene.frame.width / 2;
  const y = scene.frame.y + scene.frame.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 40, y - 20, { steps: 3 });
  await expect(away(page)).toHaveCount(1);
}

/** The finger leaves: after its wait the switch starts to come back. */
export async function release(page: Page): Promise<void> {
  await page.mouse.up();
  await expect(away(page)).toHaveCount(0);
}

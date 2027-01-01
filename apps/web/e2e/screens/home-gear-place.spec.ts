import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { mockHomeDevices } from '../home/home-devices';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { settle } from './screen-helpers';

// The routes of Playwright mock the API and do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

for (const size of [
  { width: 390, height: 790 },
  { width: 1280, height: 800 },
]) {
  test(`the gear does not move between the loading drawing and the page at ${size.width}`, async ({
    context,
    page,
  }, info) => {
    const identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    await mockHomeDevices(context, identity, await mockTvApi(context, identity));
    await installFakeEventSource(page);
    await page.setViewportSize(size);
    await page.goto('/');
    await expect(page.locator('.hero-settings')).toBeVisible();
    await expect(page.locator('#boot-skeleton')).toHaveCount(0);
    await settle(page);
    // What the eye sees: the outline of the path and half of its stroke on each side.
    const real = await page
      .locator('.hero-settings path')
      .first()
      .evaluate((path: SVGPathElement) => {
        const box = path.getBoundingClientRect();
        const stroke = parseFloat(getComputedStyle(path).strokeWidth) * path.getScreenCTM()!.a;
        return {
          x: box.x - stroke / 2,
          y: box.y - stroke / 2,
          width: box.width + stroke,
          height: box.height + stroke,
        };
      });
    const title = (await page.locator('.home-topbar .brand').boundingBox())!;

    const source = (name: string) => readFileSync(resolve(process.cwd(), 'src', name), 'utf8');
    const drawing = await context.newPage();
    await drawing.setViewportSize(size);
    await drawing.setContent(
      source('index.html').replace('<script src="boot-skeleton.js" defer></script>', ''),
    );
    await drawing.addStyleTag({ content: source('styles.css') });
    await drawing.addStyleTag({ content: source('boot-skeleton.css') });
    await drawing.evaluate(() => {
      document.documentElement.setAttribute('data-boot', 'home');
      document.documentElement.setAttribute('data-boot-chosen', '');
    });
    const drawn = (await drawing.locator('#boot-skeleton .bs-home-top > .bs-gear').boundingBox())!;
    const brand = (await drawing.locator('#boot-skeleton .bs-home-top > .bs-brand').boundingBox())!;
    await drawing.close();

    info.annotations.push({ type: 'gear', description: JSON.stringify({ drawn, real }) });
    for (const side of ['x', 'y', 'width', 'height'] as const) {
      expect(Math.abs(drawn[side] - real[side]), side).toBeLessThanOrEqual(0.5);
    }
    // The larger gear does not push the name away from the centre.
    const off = brand.x + brand.width / 2 - (title.x + title.width / 2);
    expect(Math.abs(off), 'centre of the name').toBeLessThanOrEqual(0.5);
  });
}

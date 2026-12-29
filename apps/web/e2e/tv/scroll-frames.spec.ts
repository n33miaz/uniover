import { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { scrollFrames } from './scroll-frames';

const FREEZE_MS = 1_200;

async function openList(page: Page) {
  await page.setContent(
    '<div id="list" style="height: 300px; overflow: auto"><div style="height: 2000px"></div></div>',
  );
  return page.locator('#list');
}

test.describe('medida dos quadros da rolagem', () => {
  test('o trabalho que sobrou da abertura da lista não conta como rolagem', async ({ page }) => {
    const list = await openList(page);
    await list.evaluate((_, ms) => {
      requestAnimationFrame(() => {
        const until = performance.now() + ms;
        while (performance.now() < until);
      });
    }, FREEZE_MS);

    const frames = await scrollFrames(list);

    expect(frames.steps).toBeGreaterThan(1);
    expect(frames.worst).toBeLessThan(1_000);
  });

  test('uma travada durante a rolagem continua contando', async ({ page }) => {
    const list = await openList(page);
    await list.evaluate((body, ms) => {
      body.addEventListener(
        'scroll',
        () => {
          const until = performance.now() + ms;
          while (performance.now() < until);
        },
        { once: true },
      );
    }, FREEZE_MS);

    const frames = await scrollFrames(list);

    expect(frames.worst).toBeGreaterThanOrEqual(FREEZE_MS);
  });
});

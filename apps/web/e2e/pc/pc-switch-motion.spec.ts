import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import {
  type Scene,
  drag,
  mockPc,
  openPaused,
  paintedEdge,
  release,
  seek,
} from './pc-switch-frames';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

/** One painted frame, at 60 a second. */
const FRAME = 16;
const OUT = 200;
const BACK = 360;
/** The most the edge may walk in one frame, of the whole way. The steepest start of the curve takes under a third. */
const LARGEST_STEP = 0.4;

test.beforeEach(async ({ context, page }) => {
  await mockPc(context, page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'no-preference' });
});

/** The edge in every frame from the start of the movement on show up to `until`. */
async function frames(page: Page, scene: Scene, until: number): Promise<(number | null)[]> {
  const edges: (number | null)[] = [];
  for (let time = 0; time <= until; time += FRAME) {
    await seek(page, time);
    const edge = await paintedEdge(page, scene);
    edges.push(edge);
    // The fading switch stays above the edge: never half transparent over the image or the pad.
    const bottom = await page.locator('.seg').evaluate((seg) => seg.getBoundingClientRect().bottom);
    if (edge !== null) expect.soft(bottom, `switch over the area at ${time} ms`).toBeLessThan(edge);
  }
  return edges;
}

function expectSteps(edges: (number | null)[], scene: Scene): void {
  const seen = edges.map((edge) => (edge === null ? 'none' : Math.round(edge))).join(' ');
  expect(edges, `the edge is painted in every frame: ${seen}`).not.toContain(null);
  const steps = edges.slice(1).map((edge, at) => Math.abs(edge! - edges[at]!));
  expect(Math.max(...steps), `no jump: ${seen}`).toBeLessThanOrEqual(scene.room * LARGEST_STEP);
}

for (const tab of ['mouse', 'screen'] as const) {
  test(`the top edge of the area travels with the switch, ${tab}`, async ({ page }) => {
    const scene = await openPaused(page, tab);
    const rest = await paintedEdge(page, scene);

    await drag(page, scene);
    const out = [rest, ...(await frames(page, scene, OUT + FRAME))];
    expectSteps(out, scene);
    expect(rest! - out.at(-1)!).toBeCloseTo(scene.room, -1);

    await release(page);
    const back = [out.at(-1)!, ...(await frames(page, scene, BACK + FRAME))];
    expectSteps(back, scene);
    expect(back.at(-1)).toBeCloseTo(rest!, 0);
  });

  test(`a movement cut in the middle goes on from where the switch is, ${tab}`, async ({
    page,
  }) => {
    const scene = await openPaused(page, tab);
    const rest = await paintedEdge(page, scene);

    // The movement ends half way out, and a new one starts half way back.
    await drag(page, scene);
    const edges = [rest, ...(await frames(page, scene, OUT / 4))];
    await release(page);
    edges.push(...(await frames(page, scene, BACK / 4)));
    await drag(page, scene);
    edges.push(...(await frames(page, scene, OUT + FRAME)));
    expectSteps(edges, scene);
    expect(rest! - edges.at(-1)!).toBeCloseTo(scene.room, -1);
    await page.mouse.up();
  });
}

import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockPcApi, type PcMock } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });

/** Length of the keys' slide (`--pc-slide-ms`) and a margin for a slow runner. */
const SETTLED_MS = 700;

interface Sample {
  /** Milliseconds since the touch, by the animation clock of the page. */
  at: number;
  frameTop: number;
  frameHeight: number;
  border: string;
  /** Distance from the light's band to the inner border of the frame (the farthest side); null without the light. */
  lightGap: number | null;
  imageTop: number | null;
  imageWidth: number | null;
  arrowTop: number;
  /** Time of the lap in progress; null while the light rests. */
  lap: number | null;
}

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'] };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

async function openLoading(page: Page): Promise<void> {
  await page.goto('/pc/tela');
  await expect(page.locator('app-pc-screen-page .loading')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mostrar as teclas' })).toBeVisible();
  await page.waitForTimeout(SETTLED_MS);
}

async function openImage(page: Page): Promise<void> {
  await openLoading(page);
  await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
  await injectRtcScreenFrame(page, 640, 360, 1);
  await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
  await page.waitForTimeout(SETTLED_MS);
}

/** Touches the arrow and measures the screen area before it, right after it and on every painted frame until it settles. */
const flipKeys = (page: Page): Promise<Sample[]> =>
  page.evaluate(async (settled) => {
    const start = performance.now();
    const measure = (): Sample => {
      const frame = document.querySelector<HTMLElement>('app-pc-screen-page .frame')!;
      const box = frame.getBoundingClientRect();
      const style = getComputedStyle(frame);
      const line = parseFloat(style.borderTopWidth);
      const edge = frame.querySelector('.edge')?.getBoundingClientRect();
      const stage = frame.querySelector<HTMLElement>('.stage')!;
      const image = stage.hidden ? null : stage.getBoundingClientRect();
      const turn = frame
        .querySelector('.ui-sweep')
        ?.getAnimations({ subtree: true })
        .find((item) => (item as CSSAnimation).animationName.endsWith('ring-sweep-turn'));
      return {
        at: performance.now() - start,
        frameTop: box.top,
        frameHeight: box.height,
        border: `${style.borderTopWidth} ${style.borderBottomLeftRadius}`,
        lightGap: edge
          ? Math.max(
              Math.abs(edge.top - box.top - line),
              Math.abs(edge.left - box.left - line),
              Math.abs(box.right - line - edge.right),
              Math.abs(box.bottom - line - edge.bottom),
            )
          : null,
        imageTop: image && image.top,
        imageWidth: image && image.width,
        arrowTop: document.querySelector('app-pc-bottom-keys .toggle')!.getBoundingClientRect().top,
        lap: turn ? Number(turn.currentTime) : null,
      };
    };
    const samples = [measure()];
    document.querySelector<HTMLElement>('app-pc-bottom-keys .toggle')!.click();
    // The view follows the touch in a microtask or in the next task, before anything is painted.
    await new Promise((done) => setTimeout(done, 0));
    samples.push(measure());
    while (performance.now() - start < settled) {
      await new Promise((done) => requestAnimationFrame(done));
      samples.push(measure());
    }
    return samples;
  }, SETTLED_MS);

/**
 * How far a value is from its first one when the arrow is touched, as a share of the whole way. The first painted frame of
 * an animation is near its start; a value that jumps is already most of the way there.
 */
function firstStep(samples: Sample[], key: 'frameHeight'): number {
  const from = samples[0][key];
  const way = samples.at(-1)![key] - from;
  return Math.abs((samples[1][key] - from) / way);
}

/** The value only goes one way: no overshoot, no step back. */
function expectOneWay(samples: Sample[], key: 'frameHeight'): void {
  const values = samples.map((sample) => sample[key]);
  const sign = Math.sign(values.at(-1)! - values[0]);
  for (let i = 1; i < values.length; i++)
    expect((values[i] - values[i - 1]) * sign).toBeGreaterThan(-0.6);
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`bottom keys of the PC screen (${scheme})`, () => {
    test.use({ colorScheme: scheme });

    test('the loading light follows the border of the screen area while the keys go and come', async ({
      page,
    }) => {
      await openLoading(page);
      for (const direction of ['show', 'hide']) {
        const samples = await flipKeys(page);
        for (const sample of samples) {
          expect(sample.lightGap, `${direction} at ${sample.at} ms`).toBeLessThan(0.6);
          expect(sample.border).toBe(samples[0].border);
          expect(Math.abs(sample.frameTop - samples[0].frameTop)).toBeLessThan(0.6);
        }
        // The lap goes on: its clock only starts again after the whole lap, never because of the touch.
        for (let i = 1; i < samples.length; i++) {
          const [before, now] = [samples[i - 1].lap, samples[i].lap];
          if (before !== null && now !== null && now < before)
            expect(before, direction).toBeGreaterThan(2000);
        }
      }
    });

    test('the screen area moves smoothly, and the arrow and the image stay still', async ({
      page,
    }) => {
      await openImage(page);
      for (const direction of ['show', 'hide']) {
        const samples = await flipKeys(page);
        const [first, last] = [samples[0], samples.at(-1)!];
        expect(Math.abs(last.frameHeight - first.frameHeight)).toBeGreaterThan(60);
        expect(firstStep(samples, 'frameHeight'), direction).toBeLessThan(0.35);
        expectOneWay(samples, 'frameHeight');
        for (const sample of samples) {
          expect(sample.border).toBe(first.border);
          expect(sample.arrowTop).toBeCloseTo(first.arrowTop, 0);
          expect(sample.imageTop).toBeCloseTo(first.imageTop!, 0);
          expect(sample.imageWidth).toBeCloseTo(first.imageWidth!, 0);
        }
      }
    });
  });
}

test('with reduced motion the screen area and the keys change at once and the light stands still', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openLoading(page);
  for (const direction of ['show', 'hide']) {
    const samples = await flipKeys(page);
    expect(firstStep(samples, 'frameHeight'), direction).toBeCloseTo(1, 1);
    for (const sample of samples) {
      expect(sample.arrowTop).toBeCloseTo(samples[0].arrowTop, 0);
      expect(sample.lap).toBeNull();
      expect(sample.lightGap).toBeLessThan(0.6);
    }
  }
});

test('the notes under the screen area stay clear of the arrow', async ({ page }) => {
  pc.screenOfferFailure = { status: 403, kind: 'pc-device-denied' };
  await openLoading(page);
  const note = await page.locator('app-pc-screen-page .shell > .note').first().boundingBox();
  const arrow = await page.getByRole('button', { name: 'Mostrar as teclas' }).boundingBox();
  expect(note!.y + note!.height).toBeLessThanOrEqual(arrow!.y);
});

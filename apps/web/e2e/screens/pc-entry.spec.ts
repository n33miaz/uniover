import { join } from 'node:path';
import { BrowserContext, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { PcMock, mockPcApi } from '../pc/pc-mock';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';

test.use({ serviceWorkers: 'block' });

type Box = readonly [left: number, top: number, width: number, height: number];
type Frame = Partial<Record<'switch' | 'pad' | 'key' | 'old', Box>>;

const SHOTS = process.env['PC_SHOTS'];
let pc: PcMock;

/** The first answer takes a while, so the loading shape stays long enough to be measured. */
async function slowStatus(context: BrowserContext) {
  await context.route('**/api/v1/pc/status', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    await route.fallback();
  });
}

/** Records, frame by frame, every place where the switch, the pad, the first key and the old row are drawn. */
async function recordFrames(page: Page) {
  await page.addInitScript(() => {
    const parts = {
      switch: '.bs-pc-switch, app-pc-loading .switch, app-pc-page .seg',
      pad: '.bs-pc-pad, app-pc-loading .pad, app-pc-mouse-page .pad',
      key: '.bs-pc-round, app-pc-loading .round, app-pc-bottom-keys .round',
      old: '.row-skeleton, app-pc-action-bar, app-pc-mouse-page .buttons',
    };
    const frames: Record<string, number[]>[] = [];
    const sample = () => {
      const frame: Record<string, number[]> = {};
      for (const [name, selector] of Object.entries(parts)) {
        // While one drawing fades into the next, both are there: every one of them is checked.
        for (const [index, element] of [...document.querySelectorAll(selector)].entries()) {
          if (name === 'key' && element.parentElement?.previousElementSibling) continue;
          const box = element.getBoundingClientRect();
          if (box.height > 0) frame[`${name}:${index}`] = [box.x, box.y, box.width, box.height];
        }
      }
      if (Object.keys(frame).length > 0) frames.push(frame);
      requestAnimationFrame(sample);
    };
    requestAnimationFrame(sample);
    (window as unknown as { pcFrames: unknown }).pcFrames = frames;
  });
}

const placesOf = (page: Page, part: keyof Frame) =>
  page.evaluate((name) => {
    const frames = (window as unknown as { pcFrames: Record<string, number[]>[] }).pcFrames;
    const boxes = frames.flatMap((frame) =>
      Object.entries(frame)
        .filter(([key]) => key.startsWith(`${name}:`))
        .map(([, box]) => box.map(Math.round).join(' ')),
    );
    return [...new Set(boxes)];
  }, part);

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status.capabilities = ['pc.screen.v1', 'pc.clipboard.v1'];
  Object.assign(pc.status, { name: 'Notebook' });
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

for (const visit of ['first', 'second'] as const) {
  test(`the PC remote opens in its final place and never draws the old row (${visit} visit)`, async ({
    context,
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await slowStatus(context);
    await recordFrames(page);
    if (visit === 'second') {
      await page.goto('/pc');
      await expect(page.locator('app-pc-mouse-page .pad')).toBeVisible();
    }
    await page.goto('/pc');
    await expect(page.locator('app-pc-loading .pad')).toBeVisible();
    await expect(page.locator('app-pc-mouse-page .pad')).toBeVisible();
    await expect(page.locator('#boot-skeleton')).toHaveCount(0);
    for (const part of ['switch', 'pad', 'key'] as const) {
      expect(await placesOf(page, part), part).toHaveLength(1);
    }
    expect(await placesOf(page, 'old')).toEqual([]);
  });
}

/** Where the pad and every key are drawn: by the drawing of the first paint, by the loading of the page, and at the end. */
const DRAWINGS = {
  boot: ['#boot-skeleton .bs-pc-pad', '#boot-skeleton .bs-pc-round'],
  loading: ['app-pc-loading .pad', 'app-pc-loading .round'],
  page: ['app-pc-mouse-page .pad', 'app-pc-bottom-keys .round'],
} as const;

async function recordDrawings(page: Page) {
  await page.addInitScript((drawings) => {
    const seen: Record<string, string[]> = {};
    const sample = () => {
      for (const [name, selectors] of Object.entries(drawings)) {
        const boxes = selectors.flatMap((selector) =>
          [...document.querySelectorAll(selector)].map((element) => {
            const { x, y, width, height } = element.getBoundingClientRect();
            return width > 0 ? [x, y, width, height].map(Math.round).join(' ') : 'none';
          }),
        );
        const shown = boxes.filter((box) => box !== 'none');
        if (shown.length > 0) seen[name] = shown;
      }
    };
    const eachFrame = () => {
      sample();
      requestAnimationFrame(eachFrame);
    };
    requestAnimationFrame(eachFrame);
    // Headless WebKit can stop giving frames while a still shape is on screen: the layout is read on a timer too.
    setInterval(sample, 50);
    (window as unknown as { pcDrawings: unknown }).pcDrawings = seen;
  }, DRAWINGS);
}

const drawingsOf = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { pcDrawings: Partial<Record<keyof typeof DRAWINGS, string[]>> })
        .pcDrawings,
  );

/** Opens the remote and returns what was drawn on the way. The status waits for the loading of the page to be read. */
async function openAndRecord(context: BrowserContext, page: Page) {
  let answer!: () => void;
  const sampled = new Promise<void>((resolve) => (answer = resolve));
  await context.route('**/api/v1/pc/status', async (route) => {
    await sampled;
    await route.fallback();
  });
  await recordDrawings(page);
  await page.goto('/pc');
  await expect.poll(async () => (await drawingsOf(page)).loading).toHaveLength(5);
  answer();
  await expect(page.locator('app-pc-mouse-page .pad')).toBeVisible();
  await expect(page.locator('#boot-skeleton')).toHaveCount(0);
  await expect.poll(async () => (await drawingsOf(page)).page).toHaveLength(5);
  return drawingsOf(page);
}

for (const [width, height] of [
  [320, 568],
  [390, 844],
  [844, 390],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the pad and the four keys are drawn where the page has them at ${width}x${height} (${colorScheme})`, async ({
      context,
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const { boot, loading, page: final } = await openAndRecord(context, page);
      expect(boot, 'the first paint').toEqual(final);
      expect(loading, 'the loading of the page').toEqual(final);
    });
  }
}

test('with the keys stored as put away the loading still draws them, as the page does', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.addInitScript(() =>
    localStorage.setItem('uniover.pc.keys-open.v1', '{"mouse":false,"screen":false}'),
  );
  // The row of the mouse is open each time the app starts: a stored "closed" is ignored.
  const { loading, page: final } = await openAndRecord(context, page);
  expect(loading).toEqual(final);
});

for (const [path, drawing] of [
  ['/pc/midia', 'pc-media'],
  ['/pc/atalhos', 'pc-shortcuts'],
  ['/pc/controles', 'pc-page'],
  ['/pc/energia', 'pc-page'],
]) {
  test(`${path} starts with the app header, never with the drawing of the remote`, async ({
    page,
  }) => {
    await recordFrames(page);
    const response = await page.goto(path);
    expect(await response!.text()).toContain(`<html data-boot="${drawing}"`);
    await expect(page.locator('html')).toHaveAttribute('data-boot', drawing);
    await expect(
      page.locator('app-pc-page router-outlet + *').locator('button, a').first(),
    ).toBeVisible();
    await expect(page.locator('#boot-skeleton')).toHaveCount(0);
    for (const part of ['switch', 'key'] as const) {
      expect(await placesOf(page, part), part).toEqual([]);
    }
  });
}

test('the old row stays away with the PC off, on the way back and after turning the phone', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await recordFrames(page);
  await page.goto('/pc');
  await expect(page.locator('app-pc-mouse-page .pad')).toBeVisible();
  pc.status.online = false;
  await page.reload();
  await expect(page.getByRole('heading', { name: 'PC Desconectado' })).toBeVisible();
  pc.status.online = true;
  await page.getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect(page.locator('app-pc-mouse-page .pad')).toBeVisible();
  await page.setViewportSize({ width: 844, height: 390 });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('app-pc-bottom-keys .round').first()).toBeVisible();
  expect(await placesOf(page, 'old')).toEqual([]);
});

for (const [width, height, safe] of [
  [360, 740, 0],
  [390, 844, 0],
  [430, 932, 0],
  [390, 844, 34],
] as const) {
  test(`${width}x${height}, system bar ${safe}: the TV header, and the pad as far from the switch as the switch from the header`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const inset = async () => {
      await page.evaluate(
        (value) => document.documentElement.style.setProperty('--safe-inset', `${value}px`),
        safe,
      );
      await page.evaluate(() => window.dispatchEvent(new Event('resize')));
    };
    const boxes = (root: string) =>
      page.evaluate((selector) => {
        const head = document.querySelector(`${selector} header.head`)!;
        return [...head.querySelectorAll('.back, .bare, .power, .title')].map((element) => {
          const box = element.getBoundingClientRect();
          const style = getComputedStyle(element);
          return {
            part: element.className.split(' ')[1] === 'switcher' ? 'title' : element.className,
            top: Math.round(box.top),
            height: Math.round(box.height),
            // The name is centred, so its sides depend on the letters: only its middle is compared.
            x: Math.round(element.matches('.title') ? box.left + box.width / 2 : box.left),
            colour: style.color,
          };
        });
      }, root);
    await page.goto('/tv');
    await expect(page.locator('app-tv-page .power')).toBeVisible();
    await inset();
    const tv = await boxes('app-tv-page');

    await page.goto('/pc');
    await expect(page.locator('app-pc-mouse-page .pad')).toBeVisible();
    await expect(page.locator('#boot-skeleton')).toHaveCount(0);
    await inset();
    const remote = await boxes('app-pc-page');
    const place = (list: typeof tv) => list.map(({ top, height: tall, x }) => ({ top, tall, x }));
    expect(place(remote)).toEqual(place(tv));
    const name = page.getByRole('heading', { level: 1, name: 'Notebook', exact: true });
    await expect(name).toBeVisible();
    await expect(name.locator('.chevron')).toBeVisible();

    const gaps = await page.evaluate(() => {
      const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
      // Down to the row that is seen: the circle of a key has no colour of its own.
      const [head, tabs, pad, row] = [
        '.back',
        '.seg',
        'app-pc-mouse-page .pad',
        'app-pc-bottom-keys .pill',
      ].map((selector) => box(`app-pc-page ${selector}`));
      return [tabs.top - head.bottom, pad.top - tabs.bottom, row.top - pad.bottom];
    });
    for (const gap of gaps) expect(Math.abs(gap - gaps[0]), gaps.join(' ')).toBeLessThanOrEqual(1);
    if (SHOTS)
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await screenshot(
          page,
          join(SHOTS, `pc-${info.project.name}-${width}x${height}-${safe}-${colorScheme}.png`),
        );
      }
  });
}

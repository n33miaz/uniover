import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';
/** The standard of pc-frame.css: the size of the circle, of the drawing in it, and the distance to the two edges. */
const SIZE = 46;
const ICON = 24;
const GAP = 8;

const PATHS = { mouse: '/pc', screen: '/pc/tela' } as const;
type Tab = keyof typeof PATHS;
const FRAME: Record<Tab, string> = {
  mouse: 'app-pc-mouse-page .pad',
  screen: 'app-pc-screen-page .frame',
};
const WINDOWS = {
  upright: { width: 390, height: 844 },
  narrow: { width: 320, height: 568 },
  sideways: { width: 844, height: 390 },
} as const;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  const pc = await mockPcApi(context, identity);
  pc.status = {
    ...pc.status,
    capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1', 'pc.clipboard.v1'],
  };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

const arrow = (page: Page) => page.locator('app-pc-bottom-keys .toggle');

async function open(page: Page, tab: Tab): Promise<void> {
  await page.goto(PATHS[tab]);
  await expect(arrow(page)).toBeVisible({ timeout: 15_000 });
  if (tab === 'screen') {
    await injectRtcScreenMonitors(page, [
      { id: 1, primary: true, width: 1920, height: 1080 },
      { id: 2, primary: false, width: 1280, height: 1024 },
    ]);
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator('app-pc-screen-page .corner .mouse')).toBeVisible();
  }
  await settle(page);
}

async function setKeys(page: Page, shown: boolean): Promise<void> {
  if ((await arrow(page).getAttribute('aria-expanded')) !== String(shown)) {
    await arrow(page).click();
  }
  await expect(arrow(page)).toHaveAttribute('aria-expanded', String(shown));
  // The light of the tap goes out with the finger: at rest the arrow has no colour of its own.
  await expect(arrow(page)).not.toHaveClass(/\blit\b/, { timeout: 1_000 });
  await afterFrames(page, 3);
}

/** The circles on show, with the drawing in them and the colours; and the boxes they stand in. */
const measure = (page: Page, tab: Tab) =>
  page.evaluate((frameSelector) => {
    const box = (element: Element) => {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      return { left, top, right, bottom, width, height };
    };
    const look = (element: Element, paint = element) => {
      const style = getComputedStyle(paint);
      const svg = element.querySelector('svg');
      return {
        ...box(element),
        icon: svg ? svg.getBoundingClientRect().width : null,
        ink: getComputedStyle(element).color,
        fill: style.backgroundColor,
        line: `${style.borderTopWidth} ${style.borderTopColor}`,
      };
    };
    const all = (selector: string) => [...document.querySelectorAll(selector)];
    const pill = document.querySelector('app-pc-bottom-keys .pill')!;
    return {
      frame: box(document.querySelector(frameSelector)!),
      pill: box(pill),
      arrow: look(document.querySelector('app-pc-bottom-keys .toggle')!, pill),
      corner: all('app-pc-mouse-page .settings, app-pc-screen-page .corner button').map((one) =>
        look(one),
      ),
      idle: all(
        'app-pc-mouse-page .settings, app-pc-screen-page .corner button[aria-pressed="false"]',
      ).map((one) => look(one)),
      keys: all('app-pc-bottom-keys .key').map((key) => look(key.querySelector('.round')!)),
      keyInk: all('app-pc-bottom-keys .key').map((key) => getComputedStyle(key).color),
    };
  }, FRAME[tab]);

for (const [name, size] of Object.entries(WINDOWS)) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the icons of both tabs have one size, one distance and one look (${name}, ${colorScheme})`, async ({
      page,
    }, info) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      const looks = new Set<string>();
      for (const tab of ['mouse', 'screen'] as const) {
        await open(page, tab);
        for (const shown of [false, true]) {
          await setKeys(page, shown);
          await page.mouse.move(size.width / 2, size.height / 2);
          const seen = await measure(page, tab);
          const where = `${tab}, keys ${shown ? 'open' : 'closed'}`;
          const side = tab === 'screen' && name === 'sideways';

          for (const circle of [seen.arrow, ...seen.corner, ...(shown ? seen.keys : [])]) {
            expect(circle.width, where).toBeCloseTo(SIZE, 1);
            expect(circle.height, where).toBeCloseTo(SIZE, 1);
            if (circle.icon !== null) expect(circle.icon, where).toBeCloseTo(ICON, 1);
          }

          // The arrow: closed, from the edges of the frame; open, from the edges of the row it has become.
          const home = shown ? seen.pill : seen.frame;
          if (side) {
            expect(seen.arrow.top - home.top, where).toBeCloseTo(GAP, 1);
            expect(home.right - seen.arrow.right, where).toBeCloseTo(GAP, 1);
          } else {
            expect(home.bottom - seen.arrow.bottom, where).toBeCloseTo(GAP, 1);
            expect(seen.arrow.left - home.left, where).toBeCloseTo(GAP, 1);
          }
          if (!shown) {
            const { pill, arrow: circle } = seen;
            expect([pill.left, pill.top, pill.right, pill.bottom], where).toEqual([
              circle.left,
              circle.top,
              circle.right,
              circle.bottom,
            ]);
          }

          // The other corner: the preferences at the top right, or the mouse key and the monitors at the bottom right.
          const last = seen.corner.at(-1)!;
          expect(seen.frame.right - last.right, where).toBeCloseTo(GAP, 1);
          if (tab === 'mouse') expect(last.top - seen.frame.top, where).toBeCloseTo(GAP, 1);
          else expect(seen.frame.bottom - last.bottom, where).toBeCloseTo(GAP, 1);

          for (const { ink, fill, line } of [...(shown ? [] : [seen.arrow]), ...seen.idle]) {
            looks.add([ink, fill, line].join(' | '));
          }
          for (const ink of [seen.arrow.ink, ...seen.keyInk]) {
            expect(ink, where).toBe(seen.arrow.ink);
          }
          await screenshot(
            page,
            join(
              SHOTS,
              `corner-${info.project.name}-${name}-${colorScheme}-${tab}-${shown ? 'open' : 'closed'}.png`,
            ),
          );
        }
      }
      expect([...looks], 'one ink, one fill and one border, at rest').toHaveLength(1);
      const accent = await page.evaluate(() => {
        const probe = document.createElement('i');
        probe.style.color = 'var(--a-accent)';
        document.body.append(probe);
        const { color } = getComputedStyle(probe);
        probe.remove();
        return color;
      });
      expect([...looks][0]).not.toContain(accent);
    });

    test(`over a white and over a black picture the icons stay readable (${name}, ${colorScheme})`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await open(page, 'screen');
      const worst = await page
        .locator('app-pc-screen-page .corner button[aria-pressed="false"]')
        .first()
        .evaluate((button) => {
          const canvas = document.createElement('canvas').getContext('2d', {
            willReadFrequently: true,
          })!;
          const { color, backgroundColor } = getComputedStyle(button);
          const light = (paints: string[]) => {
            for (const paint of paints) {
              canvas.fillStyle = paint;
              canvas.fillRect(0, 0, 1, 1);
            }
            const [red, green, blue] = [...canvas.getImageData(0, 0, 1, 1).data].map((value) => {
              const part = value / 255;
              return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
            });
            return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          };
          return Math.min(
            ...['#fff', '#000'].map((picture) => {
              const pair = [light([picture, backgroundColor]), light([color])].sort(
                (a, b) => b - a,
              );
              return (pair[0] + 0.05) / (pair[1] + 0.05);
            }),
          );
        });
      expect(worst).toBeGreaterThanOrEqual(4.5);
    });
  }
}

test('five monitors on a narrow phone go up in a second line, clear of the arrow', async ({
  page,
}) => {
  await page.setViewportSize(WINDOWS.narrow);
  await open(page, 'screen');
  await injectRtcScreenMonitors(
    page,
    [1, 2, 3, 4, 5].map((id) => ({ id, primary: id === 1, width: 1920, height: 1080 })),
  );
  await expect(page.locator('app-pc-screen-page .monitors button')).toHaveCount(5);
  await setKeys(page, false);
  const { arrow: home, corner, frame } = await measure(page, 'screen');
  for (const circle of corner) {
    expect(circle.left).toBeGreaterThanOrEqual(home.right);
    expect(circle.right).toBeLessThanOrEqual(frame.right);
  }
});

/** The light of a button: how strong, how big, and whether it moves. */
const lightOf = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const { opacity, transform, transitionDuration } = getComputedStyle(element, '::after');
      return { opacity: Number(opacity), transform, transitionDuration };
    });

const LIT: Record<Tab, string[]> = {
  mouse: ['app-pc-mouse-page .settings', 'app-pc-bottom-keys .toggle'],
  screen: ['app-pc-screen-page .corner .mouse', 'app-pc-screen-page .monitors button'],
};
for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`a press fills the button from its centre (motion: ${reducedMotion})`, async ({ page }) => {
    await page.setViewportSize(WINDOWS.upright);
    await page.emulateMedia({ reducedMotion });
    for (const tab of ['mouse', 'screen'] as const) {
      await open(page, tab);
      for (const selector of LIT[tab]) {
        const rest = await lightOf(page, selector);
        expect(rest.opacity, selector).toBe(0);
        if (reducedMotion === 'reduce') {
          expect(rest.transform, selector).toBe('none');
          expect(rest.transitionDuration, selector).toBe('0s');
        } else expect(rest.transform, selector).toBe('matrix(0.2, 0, 0, 0.2, 0, 0)');
        const box = (await page.locator(selector).first().boundingBox())!;
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await expect.poll(async () => (await lightOf(page, selector)).opacity, selector).toBe(1);
        // Let go outside of it: nothing opens.
        await page.mouse.move(box.x - 60, box.y - 60);
        await page.mouse.up();
      }
    }
  });
}

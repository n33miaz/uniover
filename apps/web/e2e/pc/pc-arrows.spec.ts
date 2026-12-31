import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { bottomKey } from './pc-keys';
import { mockPcApi, type PcMock } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc, rtcLog } from './rtc-fake';

// The API is mocked by the Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const TABS = { '/pc': 'app-pc-mouse-page', '/pc/tela': 'app-pc-screen-page' } as const;
type Path = keyof typeof TABS;
const SIZES = [
  { width: 320, height: 568 },
  { width: 390, height: 844 },
  { width: 844, height: 390 },
];

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status = {
    ...pc.status,
    capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1', 'pc.clipboard.v1'],
  };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
  await page.addInitScript(() =>
    localStorage.setItem('uniover.pc.keys-open.v1', '{"mouse":true,"screen":true}'),
  );
});

/** The keys that reached the PC: through the cloud while the direct channel opens, and through the channel from then on. */
async function sentKeys(page: Page): Promise<unknown[]> {
  const cloud = pc.sent('/key').map((body) => body['key']);
  const direct = ((await rtcLog(page))?.input ?? [])
    .filter((message) => message['k'] === 'cmd' && message['t'] === 'pc.key.v1')
    .map((message) => (message['b'] as Record<string, unknown>)['key']);
  return [...cloud, ...direct];
}

const pad = (page: Page) => page.locator('[data-arrow-pad]');

async function open(page: Page, path: Path): Promise<void> {
  await page.goto(path);
  await expect(bottomKey(page, 'arrows')).toBeEnabled({ timeout: 15_000 });
  if (path === '/pc/tela') {
    await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
  }
  await settle(page);
}

/** The boxes of the pad and of everything it has to leave free. */
const places = (page: Page, tab: string) =>
  page.evaluate((root) => {
    const boxes = (selector: string) =>
      [...document.querySelectorAll(selector)]
        .filter((element) => element.getClientRects().length > 0)
        .map((element) => {
          const { left, top, right, bottom } = element.getBoundingClientRect();
          return { left, top, right, bottom };
        });
    return {
      pad: boxes('[data-arrow-pad]')[0],
      ring: boxes('[data-arrow-pad] .ring')[0],
      area: boxes(`${root} .pc-frame`)[0],
      free: boxes(`app-pc-bottom-keys .toggle, ${root} .corner button, ${root} .buttons button`),
      rounds: boxes('app-pc-bottom-keys .key'),
    };
  }, tab);

for (const [path, tab] of Object.entries(TABS) as [Path, string][]) {
  for (const size of SIZES) {
    test(`${path} at ${size.width}x${size.height}: the arrows open over the area and cover nothing that is used`, async ({
      page,
    }) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page, path);
      await bottomKey(page, 'arrows').click();
      await expect(pad(page)).toBeVisible();
      await expect(page.locator('app-pc-action-bar')).toHaveCount(0);

      for (const shown of [true, false]) {
        const seen = await places(page, tab);
        const where = `keys ${shown ? 'open' : 'closed'}`;
        expect(seen.pad.left, where).toBeGreaterThanOrEqual(0);
        expect(seen.pad.right, where).toBeLessThanOrEqual(size.width);
        expect(seen.pad.bottom, where).toBeLessThanOrEqual(seen.area.bottom);
        expect(seen.ring.right - seen.ring.left, where).toBeGreaterThanOrEqual(3 * 44);
        for (const other of [...seen.free, ...(shown ? seen.rounds : [])]) {
          const apart =
            other.left >= seen.pad.right ||
            other.right <= seen.pad.left ||
            other.top >= seen.pad.bottom ||
            other.bottom <= seen.pad.top;
          expect(apart, `${where}: ${JSON.stringify([other, seen.pad])}`).toBe(true);
        }
        if (!shown) break;
        for (const key of seen.rounds) {
          expect(key.right - key.left).toBeGreaterThanOrEqual(44);
          expect(key.bottom - key.top).toBeGreaterThanOrEqual(44);
        }
        expect(await smallTargets(page)).toEqual([]);
        await page.locator('app-pc-bottom-keys .toggle').click();
        await settle(page);
      }
    });
  }

  test(`${path}: each button sends its key, and the pad is still there after a reload`, async ({
    page,
  }) => {
    await page.setViewportSize(SIZES[1]);
    await open(page, path);
    await bottomKey(page, 'arrows').click();
    for (const name of [
      'Seta para cima',
      'Seta para a esquerda',
      'Seta para baixo',
      'Seta para a direita',
      'Enter',
      'Esc (Escape)',
      'Tab',
    ]) {
      const button = pad(page).getByRole('button', { name, exact: true });
      const box = (await button.boundingBox())!;
      // An arrow has the box of the whole ring: the touch goes to its own side of it.
      const at = {
        'Seta para cima': { x: box.width / 2, y: 22 },
        'Seta para a esquerda': { x: 22, y: box.height / 2 },
        'Seta para baixo': { x: box.width / 2, y: box.height - 22 },
        'Seta para a direita': { x: box.width - 22, y: box.height / 2 },
      }[name];
      await button.click(at ? { position: at } : {});
    }
    await expect
      .poll(() => sentKeys(page))
      .toEqual(['UP', 'LEFT', 'DOWN', 'RIGHT', 'ENTER', 'ESCAPE', 'TAB']);

    await open(page, path);
    await expect(pad(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(pad(page)).toHaveCount(0);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${path}: no accessibility failure with the arrows open (${colorScheme})`, async ({
      page,
    }) => {
      await page.setViewportSize(SIZES[1]);
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await open(page, path);
      await bottomKey(page, 'arrows').click();
      await expect(pad(page)).toBeVisible();
      await expectNoA11yViolations(page);
    });
  }
}

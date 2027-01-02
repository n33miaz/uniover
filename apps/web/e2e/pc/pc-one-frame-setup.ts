import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { installFakeKeyboard } from './fake-keyboard';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

export const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';

/** Each window with the height a phone (or tablet) keyboard takes in it. */
export const SIZES = [
  { width: 320, height: 568, keyboard: 253 },
  { width: 360, height: 740, keyboard: 320 },
  { width: 412, height: 915, keyboard: 340 },
  { width: 768, height: 1024, keyboard: 400 },
] as const;
const TABS = { mouse: '/pc', screen: '/pc/tela' } as const;
export type Tab = keyof typeof TABS;
export const AREA: Record<Tab, string> = {
  mouse: 'app-pc-mouse-page .pad',
  screen: 'app-pc-screen-page .frame',
};

/** Call once at the top of each spec: the hooks of a shared module would reach only one of them. */
export function useOneFrame(): void {
  // The API is mocked by the Playwright routes, which do not see what goes through the service worker.
  test.use({ serviceWorkers: 'block' });
  test.beforeEach(async ({ context, page }) => {
    const identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    const pc = await mockPcApi(context, identity);
    pc.status = {
      ...pc.status,
      capabilities: [
        'pc.rtc.v1',
        'pc.screen.v1',
        'pc.abs.v1',
        'pc.clipboard.v1',
        'pc.key.v2',
        'pc.text.v2',
      ],
    };
    await mockTvApi(context, identity);
    await installFakeEventSource(page);
    await installFakeRtc(page);
    await installFakeKeyboard(page);
  });
}

const arrow = (page: Page) => page.locator('app-pc-bottom-keys .toggle');

export async function open(page: Page, tab: Tab): Promise<void> {
  await page.goto(TABS[tab]);
  await expect(arrow(page)).toBeVisible({ timeout: 15_000 });
  if (tab === 'screen') {
    await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
    await injectRtcScreenFrame(page, 1280, 720, 1);
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
  }
  await settle(page);
}

export async function setKeys(page: Page, shown: boolean): Promise<void> {
  const want = String(shown);
  if ((await arrow(page).getAttribute('aria-expanded')) !== want) await arrow(page).click();
  await expect(arrow(page)).toHaveAttribute('aria-expanded', want);
  await afterFrames(page, 3);
}

export const noSideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/** Every element both tabs have. A new one enters with one line. */
export const COMMON = {
  header: '.head',
  back: '.head .back',
  menu: '.head .bare',
  name: '.head .title',
  state: '.head .status',
  power: '.head .power',
  switcher: '.seg',
  'switcher mouse': '.seg a:first-child',
  'switcher screen': '.seg a:last-child',
  frame: `${AREA.mouse}, ${AREA.screen}`,
  'row of keys': 'app-pc-bottom-keys',
  bar: 'app-pc-bottom-keys .pill',
  arrow: 'app-pc-bottom-keys .toggle',
  keyboard: 'app-pc-bottom-keys [data-key="keyboard"]',
  arrows: 'app-pc-bottom-keys [data-key="arrows"]',
  shortcuts: 'app-pc-bottom-keys [data-key="shortcuts"]',
  media: 'app-pc-bottom-keys [data-key="media"]',
  clipboard: 'app-pc-bottom-keys [data-key="clipboard"]',
  'live text': '.echo',
} as const;
export type Common = keyof typeof COMMON;
export const SIDES = ['x', 'y', 'width', 'height'] as const;
/** What the two tabs have in common in an element: its box and how round its corners are. */
export const SHAPE = [...SIDES, 'radius'] as const;
export type Boxes = Partial<Record<Common, Record<(typeof SHAPE)[number], number>>>;

/** The box and the corner of every common element on show. */
export const commonBoxes = (page: Page): Promise<Boxes> =>
  page.evaluate((list) => {
    const found: Record<string, Record<'x' | 'y' | 'width' | 'height' | 'radius', number>> = {};
    for (const [name, selector] of Object.entries(list)) {
      const shown = [...document.querySelectorAll(selector)].filter(
        (element) => element.getClientRects().length > 0,
      );
      if (shown.length > 1) throw new Error(`${name}: ${shown.length} elements on show`);
      if (shown.length === 0) continue;
      const { x, y, width, height } = shown[0].getBoundingClientRect();
      const radius = parseFloat(getComputedStyle(shown[0]).borderTopLeftRadius);
      found[name] = { x, y, width, height, radius };
    }
    return found;
  }, COMMON);

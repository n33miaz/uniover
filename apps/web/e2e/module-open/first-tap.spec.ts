import { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { MODULES, ModuleName, mockModules, preparePage, showCard } from './open-measure';

// The mocks do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

/** The files asked for, in order, and what screen each one that arrived brings (the selector its code declares). */
function watchCode(page: Page) {
  const asked: string[] = [];
  const arrived: string[] = [];
  page.on('request', (request) => {
    if (/\/chunk-[\w-]+\.js$/.test(request.url())) asked.push(request.url());
  });
  page.on('response', (response) => {
    if (!/\/chunk-[\w-]+\.js$/.test(response.url())) return;
    void response
      .text()
      .then((text) => arrived.push(text))
      .catch(() => undefined);
  });
  const has = (selector: string) => arrived.some((text) => text.includes(selector));
  return { asked, has };
}

/** The speed of the network the page is told about: what decides if anything is loaded ahead of a touch. */
async function tellConnection(
  page: Page,
  connection: { effectiveType: string; saveData: boolean },
) {
  await page.addInitScript((value) => {
    Object.defineProperty(Navigator.prototype, 'connection', {
      configurable: true,
      get: () => value,
    });
  }, connection);
}

/** `initTimeoutMs` of `AUTH_CONFIG`. */
const SESSION_WAIT_MS = 3_000;
const LAST_AREA = 'app-settings-page';

test('after the first screen, the first tap on each module downloads no code before its content', async ({
  context,
  page,
}) => {
  await mockModules(context);
  await preparePage(page);
  await tellConnection(page, { effectiveType: '4g', saveData: false });
  const code = watchCode(page);
  await page.goto('/');
  await expect.poll(() => code.has(LAST_AREA), { timeout: 30_000 }).toBe(true);

  for (const name of Object.keys(MODULES) as ModuleName[]) {
    const { card, content } = MODULES[name];
    await showCard(page, name);
    // The controls of a card come when it gets to the front, before any tap: they are not counted against the tap.
    if (name !== 'settings') {
      const front = page.locator(`article.card.current[data-module="${name}"]`);
      await expect(front).toBeVisible();
      await expect(front.locator('.controls:empty')).toHaveCount(0);
    }
    const before = code.asked.length;
    await page.locator(card).click();
    await expect(page.locator(content)).toBeVisible();
    // The tour of the module is a file of its own, asked for once the screen is there.
    expect(code.asked.length - before, `${name}: files asked for`).toBeLessThanOrEqual(1);
    await page.goBack();
    await expect(page.locator(card)).toBeVisible();
  }
});

test('a returning person has the code of the first screen coming while the session is confirmed', async ({
  context,
  page,
}) => {
  await mockModules(context);
  await preparePage(page);
  await page.goto('/');
  await expect(page.locator(MODULES.tv.card)).toBeVisible();

  // The app stops waiting for the session after a while and opens without it: here it waits for as long as it takes.
  await page.addInitScript((giveUpMs) => {
    const real = window.setTimeout.bind(window);
    window.setTimeout = ((run: () => void, ms?: number) =>
      ms === giveUpMs ? 0 : real(run, ms)) as typeof window.setTimeout;
  }, SESSION_WAIT_MS);
  let answer!: () => void;
  const gate = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/api/v1/identity/auth/refresh', async (route) => {
    await gate;
    await route.fallback();
  });
  const code = watchCode(page);
  await page.reload({ waitUntil: 'commit' });
  await expect.poll(() => code.has('app-home-page') && code.has('app-shell')).toBe(true);
  await expect(page.locator(MODULES.tv.card)).toHaveCount(0);
  answer();
  await expect(page.locator(MODULES.tv.card)).toBeVisible();
});

test('a visitor never downloads the code of the app', async ({ context, page }) => {
  await mockIdentityApi(context);
  const code = watchCode(page);
  await page.goto('/');
  await expect(page.locator('app-landing-page')).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(code.has('app-home-page')).toBe(false);
});

test('on a slow network nothing is loaded ahead, and the finger down brings the module at once', async ({
  context,
  page,
}) => {
  await mockModules(context);
  await preparePage(page);
  await tellConnection(page, { effectiveType: '3g', saveData: false });
  const code = watchCode(page);
  await page.goto('/');
  await expect(page.locator(MODULES.tv.card)).toBeVisible();
  await page.waitForLoadState('networkidle');
  expect(code.has('app-tv-page')).toBe(false);

  await page.locator(MODULES.tv.card).dispatchEvent('pointerdown');
  await expect.poll(() => code.has('app-tv-page')).toBe(true);
  // The finger has not left the screen: the module is not open yet.
  expect(new URL(page.url()).pathname).toBe('/');
});

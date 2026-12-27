import { BrowserContext, Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';

// The screen of an old installation (ADR 0052). The site under test may still offer the old Android app, so the two files
// that say what it serves are answered here; the manifest is the real one.
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });

const APK = 'https://uniover.onrender.com/instalar/uniover.apk';
const NEW_BUILD = 99_000_000;
const OLD_BUILD = 17_806_144;
const SHELL_UA =
  'Mozilla/5.0 (Linux; Android 14; Pixel 7; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36 UniOverApp/0.89.3';

let identity: IdentityMock;
let outdatedLock: boolean;
let outdatedLockIos: boolean | undefined;

test.beforeEach(async ({ context }) => {
  identity = await mockIdentityApi(context);
  outdatedLock = true;
  // One of the two projects is an iPhone, which the screen covers only when the site asks for it.
  outdatedLockIos = true;
  await context.route('**/app-shell.json*', (route) =>
    route.fulfill({
      json: {
        outdatedLock,
        outdatedLockIos,
        android: { latest: '9.0.0', minimum: '9.0.0', url: APK },
      },
    }),
  );
  await context.route('**/instalar/app.json*', (route) =>
    route.fulfill({ json: { android: { build: NEW_BUILD } } }),
  );
});

async function installed(page: Page) {
  await page.addInitScript(() => {
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query === '(display-mode: standalone)'
        ? ({
            matches: true,
            media: query,
            addEventListener: () => undefined,
            removeEventListener: () => undefined,
          } as unknown as MediaQueryList)
        : original(query);
  });
}
const lock = (page: Page) => page.getByRole('dialog', { name: 'O UniOver tem nome e ícone novos' });
/** Only the iPhone leaves the app for the install page, through Safari. */
const SAFARI = /^x-safari-https?:\/\/[^/]+\/instalar$/;
/** Android updates the old web app in place: no link, the screen waits for the message of the browser. */
const isAndroid = (project: string) => project === 's23-fe';
const look = (page: Page) => lock(page).getByRole('button', { name: 'Verificar Agora' });
const later = (page: Page) => lock(page).getByRole('button', { name: 'Continuar por Agora' });

async function expectWayOut(page: Page, project: string) {
  if (isAndroid(project)) {
    await expect(look(page)).toBeVisible();
    await expect(lock(page).getByRole('link')).toHaveCount(0);
  } else {
    await expect(lock(page).getByRole('link')).toHaveCount(1);
    await expect(lock(page).getByRole('link')).toHaveAttribute('href', SAFARI);
  }
}
const settled = (page: Page) =>
  page.waitForFunction(() =>
    [...document.querySelectorAll<HTMLElement>('.bs-root')].every(
      (el) => getComputedStyle(el).opacity === '0',
    ),
  );

for (const [app, path] of [
  ['root', '/'],
  ['tv', '/tv/'],
  ['treino', '/treino/'],
  ['pc', '/pc/'],
]) {
  test(`an old installation of ${app} is covered before the sign-in, and a reload does not lift it`, async ({
    page,
  }, testInfo) => {
    await installed(page);
    await page.goto(`${path}?uniover_app=${app}`);
    await expect(lock(page)).toBeVisible();
    await expectWayOut(page, testInfo.project.name);
    await page.reload();
    await expect(lock(page)).toBeVisible();
  });
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`covers the whole signed-in app in the ${colorScheme} theme`, async ({ page }, testInfo) => {
    identity.role = 'owner';
    identity.loggedIn = true;
    await page.emulateMedia({ colorScheme });
    await installed(page);
    await page.goto('/?uniover_app=root');
    await expect(lock(page)).toBeVisible();
    await settled(page);

    const size = page.viewportSize()!;
    expect(await lock(page).boundingBox()).toEqual({ x: 0, y: 0, ...size });
    // Nothing under it answers, and Escape (the back gesture of Android) does not close it, however many times.
    for (let i = 0; i < 3; i++) await page.keyboard.press('Escape');
    await expect(lock(page)).toBeVisible();
    for (let i = 0; i < 4; i++) await page.keyboard.press('Tab');
    expect(
      await page.evaluate(
        () =>
          document.activeElement === document.body ||
          !!document.activeElement?.closest('app-outdated-install-screen'),
      ),
    ).toBe(true);
    await expect(page.locator('app-update-banner, app-identity-card')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await screenshot(page, testInfo.outputPath(`web-${colorScheme}.png`));
  });
}

test('fits a small phone with large text', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 320, height: 480 });
  await installed(page);
  await page.addInitScript(() => {
    document.addEventListener('DOMContentLoaded', () => {
      document.documentElement.style.fontSize = '200%';
    });
  });
  await page.goto('/?uniover_app=root');
  await expect(lock(page)).toBeVisible();
  let last = lock(page).getByRole('link');
  if (isAndroid(testInfo.project.name)) {
    // The screen is at its tallest after an attempt, with the address and the way to go on.
    await look(page).click();
    last = later(page);
  }
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await expectNoHorizontalScroll(page);
});

test('on Android, an attempt shows the address and lets the person go on for now', async ({
  page,
}, testInfo) => {
  test.skip(!isAndroid(testInfo.project.name), 'only Android updates the web app in place');
  await installed(page);
  await page.goto('/?uniover_app=root');
  await look(page).click();
  await expect(lock(page).locator('code')).toHaveText(/\/instalar\?trocar$/);
  await expect(lock(page).getByRole('button', { name: 'Copiar Endereço' })).toBeVisible();
  await later(page).click();
  await expect(lock(page)).toHaveCount(0);
  await page.reload();
  await expect(page.locator('app-update-banner')).toHaveCount(1);
  await expect(lock(page)).toHaveCount(0);
});

test.describe('in Chrome, which changes the stored start_url by itself', () => {
  const CURRENT = '/?uniover_app=root&uniover_rev=2';

  /** One browser, with a window of the installed app or a tab each time: the storage of the device stays. */
  async function open(context: BrowserContext, url: string, standalone: boolean) {
    const page = await context.newPage();
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'userAgentData', {
        value: { brands: [{ brand: 'Google Chrome', version: '150' }], platform: 'Android' },
      });
      for (const name of ['onbeforeinstallprompt', 'onappinstalled']) {
        if (!(name in window)) Object.defineProperty(window, name, { value: null });
      }
    });
    if (standalone) await installed(page);
    await page.goto(url);
    await expect(page.locator('app-root')).toBeAttached();
    return page;
  }

  test('after an old opening, the current start_url frees only Android', async ({
    context,
  }, testInfo) => {
    const first = await open(context, '/?uniover_app=root', true);
    await expect(lock(first)).toBeVisible();
    await first.close();
    const next = await open(context, CURRENT, true);
    if (isAndroid(testInfo.project.name)) {
      // There the start_url only changes with the update the person accepted.
      await expect(next.locator('app-update-banner')).toHaveCount(1);
      await expect(lock(next)).toHaveCount(0);
    } else {
      await expect(lock(next)).toBeVisible();
    }
  });

  for (const sign of ['beforeinstallprompt', 'appinstalled']) {
    test(`the new installation is free after ${sign} in a tab`, async ({ context }) => {
      const old = await open(context, '/?uniover_app=root', true);
      await expect(lock(old)).toBeVisible();
      await old.close();

      const tab = await open(context, '/', false);
      await expect(tab.locator('app-update-banner')).toHaveCount(1);
      await tab.evaluate(
        (type) => window.dispatchEvent(new Event(type, { cancelable: true })),
        sign,
      );
      const current = await open(context, CURRENT, true);
      await expect(current.locator('app-update-banner')).toHaveCount(1);
      await expect(lock(current)).toHaveCount(0);
    });
  }
});

test.describe('never shows', () => {
  const nothing = async (page: Page) => {
    await expect(page.locator('app-root')).toBeAttached();
    await expect(page.locator('app-update-banner')).toHaveCount(1);
    await expect(lock(page)).toHaveCount(0);
  };

  test('in a browser tab', async ({ page }) => {
    await page.goto('/?uniover_app=root');
    await nothing(page);
  });

  test('in a current installation, by the start_url the site serves', async ({ page, request }) => {
    const manifest = (await (await request.get('/manifest.webmanifest')).json()) as {
      start_url: string;
    };
    await installed(page);
    await page.goto(manifest.start_url);
    await nothing(page);
  });

  test('with the switch off', async ({ page }) => {
    outdatedLock = false;
    await installed(page);
    await page.goto('/?uniover_app=root');
    await nothing(page);
  });
});

test.describe('on an iPhone while the site does not ask for it', () => {
  test.use({
    userAgent:
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  });

  test('an old installation opens the app, signed in, without the screen or the card', async ({
    page,
  }, testInfo) => {
    outdatedLockIos = undefined;
    identity.role = 'owner';
    identity.loggedIn = true;
    await installed(page);
    await page.addInitScript(() =>
      localStorage.setItem('uniover.app-identity.root', 'identidade-antiga'),
    );
    const decided = page.waitForResponse('**/app-shell.json?fresh');
    await page.goto('/?uniover_app=root');
    await decided;
    // The notices come only after the decision about the screen.
    await expect(page.locator('app-update-banner')).toHaveCount(1);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
    await expect(lock(page)).toHaveCount(0);
    await expect(page.locator('app-identity-card')).toHaveCount(0);
    await settled(page);
    await screenshot(page, testInfo.outputPath('iphone-open.png'));
  });
});

test('leaves when the connection drops', async ({ page, context }) => {
  await installed(page);
  await page.goto('/?uniover_app=root');
  await expect(lock(page)).toBeVisible();
  await context.setOffline(true);
  await expect(lock(page)).toHaveCount(0);
  await context.setOffline(false);
  await expect(lock(page)).toBeVisible();
});

test.describe('inside the Android app', () => {
  test.use({ userAgent: SHELL_UA });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`updates an old one in place, in the ${colorScheme} theme`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== 's23-fe', 'the app shell is an Android WebView');
      await page.emulateMedia({ colorScheme });
      await page.addInitScript((build) => {
        const info = async () => ({ version: 2, needsPermission: false, families: [], build });
        Object.assign(window, { Capacitor: { Plugins: { UniOverTv: { info } } } });
      }, OLD_BUILD);
      await page.goto('/');
      await expect(lock(page)).toBeVisible();
      await expect(lock(page)).not.toContainText(/desinstal|remov/i);
      await expect(lock(page).getByRole('link')).toHaveAttribute('href', APK);
      // The notice of an app below the minimum would say the same thing a second time.
      await expect(page.locator('app-shell-update-banner')).toHaveCount(0);
      await settled(page);
      await screenshot(page, testInfo.outputPath(`app-${colorScheme}.png`));
    });
  }

  test('shows the other notices when the app never answers', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== 's23-fe', 'the app shell is an Android WebView');
    await page.addInitScript(() => {
      const info = () => new Promise(() => undefined);
      Object.assign(window, { Capacitor: { Plugins: { UniOverTv: { info } } } });
    });
    await page.goto('/');
    await expect(page.locator('app-shell-update-banner')).toHaveCount(1, { timeout: 15_000 });
    await expect(lock(page)).toHaveCount(0);
  });
});

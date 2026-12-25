import { Page } from '@playwright/test';
import app from '../../public/instalar/app.json';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import {
  expect,
  expectNoHorizontalScroll,
  screenshot,
  test,
  waitForServiceWorkerControl,
} from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';

// The service worker would hide the requests of the page from the test.
test.use({ serviceWorkers: 'block' });

/** Folder of the images to look at; without the variable the test only measures. */
const SHOTS = process.env['INSTALL_SHOTS'];

const CHROME = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0';
const IPHONE =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const SYSTEMS = [
  {
    name: 'Android',
    ua: `Mozilla/5.0 (Linux; Android 14; SM-S711B) ${CHROME} Mobile Safari/537.36`,
    says: 'Baixar o app',
  },
  {
    name: 'iPhone',
    ua: `${IPHONE} Version/17.5 Mobile/15E148 Safari/604.1`,
    says: 'Escolha Adicionar à Tela de Início',
  },
  {
    name: 'Windows',
    ua: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`,
    says: 'O programa deixa você controlar este PC pelo celular.',
  },
  {
    name: 'Mac',
    ua: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME} Safari/537.36`,
    says: 'No Safari: Arquivo > Adicionar ao Dock.',
  },
];

/** A touch screen makes a Mac an iPad, and the devices of these projects have one. */
async function noTouch(page: Page): Promise<void> {
  await page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 0 }),
  );
}

async function open(page: Page): Promise<void> {
  await page.goto('/instalar');
  await expect(page.getByRole('heading', { level: 1, name: 'Instale o UniOver' })).toBeVisible();
  await expect(page.locator('#boot-skeleton, app-update-skeleton .bs-root')).toHaveCount(0);
}

let identity: IdentityMock;

test.beforeEach(async ({ context }) => {
  identity = await mockIdentityApi(context);
});

for (const system of SYSTEMS) {
  test.describe(system.name, () => {
    test.use({ userAgent: system.ua });

    test(`opens on the ${system.name} in use, accessible and with room to tap`, async ({
      page,
    }) => {
      await noTouch(page);
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await open(page);
      const first = page.locator('.group li[data-system]').first();
      await expect(first).toHaveAttribute('data-system', system.name);
      await expect(first).toContainText(system.says);
      await expect(page.locator('.group h3')).toHaveCount(4);
      await expectNoHorizontalScroll(page);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
      await page.setViewportSize({ width: 320, height: 568 });
      await expectNoHorizontalScroll(page);
    });

    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ]) {
      for (const colorScheme of ['light', 'dark'] as const) {
        test(`is drawn in ${width}x${height}, ${colorScheme}`, async ({ page }) => {
          test.skip(!SHOTS, 'only to look at the page');
          await noTouch(page);
          await page.setViewportSize({ width, height });
          await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
          await open(page);
          await screenshot(page, `${SHOTS}/${system.name}-${width}-${colorScheme}.png`, {
            fullPage: true,
          });
        });
      }
    }
  });
}

test('the presentation leads here without an account', async ({ page }) => {
  await page.goto('/conhecer');
  await page.getByRole('link', { name: 'Instalar', exact: true }).first().click();
  await expect(page).toHaveURL(/\/instalar$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Instale o UniOver' })).toBeVisible();
});

/** The requests to the API from now on. */
function apiCalls(page: Page): string[] {
  const calls: string[] = [];
  page.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) calls.push(`${request.method()} ${pathname}`);
  });
  return calls;
}

const back = (page: Page) => page.getByRole('button', { name: 'Voltar', exact: true });
const signedInTitle = (page: Page) =>
  page.getByRole('heading', { level: 1, name: 'Instalar o uniover' });

test.describe('with a session', () => {
  test.beforeEach(async ({ page }) => {
    identity.loggedIn = true;
    await page.emulateMedia({ reducedMotion: 'reduce' });
  });

  for (const [width, height] of [
    [390, 844],
    [1280, 800],
  ]) {
    test(`goes from the settings to the page and back, ${width} wide`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.goto('/ajustes');
      await page.getByRole('link', { name: 'Instalar o uniover' }).click();
      await expect(page).toHaveURL(/\/instalar$/);
      await expect(signedInTitle(page)).toBeVisible();
      await expect(page.getByRole('heading', { level: 1 })).toHaveCount(1);
      await expectNoHorizontalScroll(page);
      if (SHOTS) await screenshot(page, `${SHOTS}/signed-in-${width}.png`);

      // A reload keeps the way back.
      await page.reload();
      await back(page).click();
      await expect(page).toHaveURL(/\/ajustes$/);
      await expect(page.getByRole('heading', { level: 1, name: 'Configurações' })).toBeVisible();
    });
  }

  test('opened by its address, goes back to the start of the app', async ({ page }) => {
    await page.goto('/instalar');
    await back(page).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(/Bom dia|Boa tarde|Boa noite/);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`fits 320 wide, accessible, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 320, height: 568 });
      await page.goto('/instalar');
      await expect(back(page)).toBeVisible();
      await settle(page);
      await expectNoHorizontalScroll(page);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
      if (SHOTS) await screenshot(page, `${SHOTS}/signed-in-320-${colorScheme}.png`);
    });
  }
});

test.describe('without a session', () => {
  test('has no way back and the page asks nothing of the API', async ({ page }) => {
    const calls = apiCalls(page);
    await open(page);
    await page.waitForTimeout(1500);
    // The one check of the session that the app makes at its start, on any address, is not of the page.
    expect(calls.filter((call) => call !== 'POST /api/v1/identity/auth/refresh')).toEqual([]);
    expect(identity.refreshCalls).toBeLessThanOrEqual(1);
    await expect(back(page)).toHaveCount(0);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`fits 320 wide, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 320, height: 568 });
      await open(page);
      await expectNoHorizontalScroll(page);
    });
  }
});

test.describe('the Android app', () => {
  test.use({ userAgent: SYSTEMS[0].ua });

  test('is downloaded from the site itself with its own name', async ({ page }) => {
    // The file is only in the published image: the answer of the server is simulated here.
    await page.context().route(`**${app.android.url}`, (route) =>
      route.fulfill({
        contentType: 'application/vnd.android.package-archive',
        body: 'the app',
      }),
    );
    await open(page);
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByRole('link', { name: 'Baixar o app' }).click(),
    ]);
    expect(new URL(download.url()).pathname).toBe('/instalar/uniover.apk');
    expect(download.suggestedFilename()).toBe('uniover.apk');
    await expect(page).toHaveURL(/\/instalar$/);
  });

  test('has its code to check, opened with the keyboard', async ({ page }) => {
    await open(page);
    const check = page.getByText('Conferir o arquivo');
    const code = page.getByText(app.android.sha256);
    await expect(code).toBeHidden();
    await check.focus();
    await page.keyboard.press('Enter');
    await expect(code).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  test('comes before the browser shortcut, which has its own dialog', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await open(page);
    await page.evaluate(() => {
      const event = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
        prompt: () => Promise.resolve(),
        userChoice: Promise.resolve({ outcome: 'accepted' }),
      });
      window.dispatchEvent(event);
    });
    await page.getByRole('button', { name: 'Criar um atalho' }).click();
    await expect(page.locator('.here').getByRole('status')).toContainText(
      'Pronto. O UniOver já está na sua tela inicial.',
    );
    await expect(page.getByRole('link', { name: 'Baixar o app' })).toBeVisible();
    await settle(page);
    await expectNoA11yViolations(page);
  });
});

test.describe('inside the Android app', () => {
  test.use({ userAgent: `${SYSTEMS[0].ua} UniOverApp/0.89.3` });

  for (const [name, build, offer] of [
    ['an older build', app.android.build - 1, 'link'],
    ['the build of the site', app.android.build, 'none'],
    ['a build it does not tell', undefined, 'address'],
  ] as const) {
    test(`${name} is offered: ${offer}`, async ({ page }) => {
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await page.addInitScript((told) => {
        const info = async () => ({
          version: 2,
          needsPermission: false,
          families: [],
          build: told,
        });
        Object.assign(window, { Capacitor: { Plugins: { UniOverTv: { info } } } });
      }, build);
      await open(page);
      const card = page.locator('.here');
      await expect(card.getByRole('status')).toContainText('Já está instalado');
      const link = card.getByRole('link', { name: 'Baixar o app' });
      await expect(link).toHaveCount(offer === 'link' ? 1 : 0);
      if (offer === 'link') await expect(link).toHaveAttribute('href', app.android.url);
      await expect(card.getByText('uniover.onrender.com/instalar')).toHaveCount(
        offer === 'address' ? 1 : 0,
      );
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
      await page.setViewportSize({ width: 320, height: 568 });
      await expectNoHorizontalScroll(page);
      if (SHOTS) await screenshot(page, `${SHOTS}/app-${offer}.png`, { fullPage: true });
    });
  }
});

test.describe('with the service worker in charge', () => {
  test.use({ serviceWorkers: 'allow' });

  test('the file goes to the network and the page stays the app', async ({ page }) => {
    await page.goto('/entrar');
    await waitForServiceWorkerControl(page);
    for (const path of ['/instalar', '/instalar/']) {
      expect((await page.goto(path))?.status()).toBe(200);
      await expect(
        page.getByRole('heading', { level: 1, name: 'Instale o UniOver' }),
      ).toBeVisible();
    }
    // The test server has no app file: what matters is its 404, not the saved page of the worker.
    // Chromium rejects a navigation to an empty 404, so the status comes from the response.
    const [response] = await Promise.all([
      page.waitForResponse(`**${app.android.url}`),
      page.goto(app.android.url).catch(() => undefined),
    ]);
    expect(response.status()).toBe(404);
  });
});

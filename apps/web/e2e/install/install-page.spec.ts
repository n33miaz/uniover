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
import { offerInstall } from './device';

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
    says: 'Baixar o App para Android',
  },
  {
    name: 'iPhone',
    ua: `${IPHONE} Version/17.5 Mobile/15E148 Safari/604.1`,
    says: 'Escolha Adicionar à Tela de Início',
  },
  {
    name: 'Windows',
    ua: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) ${CHROME} Safari/537.36`,
    says: 'Baixar para Windows',
  },
  {
    name: 'Mac',
    ua: `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ${CHROME} Safari/537.36`,
    says: 'No Safari: Arquivo > Adicionar ao Dock',
  },
];

interface Shift {
  readonly value: number;
}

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
      const here = page.locator('.here');
      await expect(here).toHaveAttribute('data-system', system.name);
      await expect(here).toContainText(system.says);
      const others = page.locator('li[data-system]');
      await expect(others).toHaveCount(3);
      for (const other of await others.all()) await expect(other).toBeHidden();
      await expectNoHorizontalScroll(page);
      await expectNoA11yViolations(page);
      for (const summary of await page.locator('summary').all()) await summary.click();
      for (const other of await others.all()) await expect(other).toBeVisible();
      await expectNoHorizontalScroll(page);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
      await page.setViewportSize({ width: 320, height: 568 });
      await expectNoHorizontalScroll(page);
    });

    test(`shows all of the ${system.name} without a scroll, and nothing jumps`, async ({
      page,
      browserName,
    }) => {
      await noTouch(page);
      await page.addInitScript(() => {
        const shifts: number[] = [];
        Object.assign(window, { shifts });
        if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) return;
        new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) shifts.push((entry as unknown as Shift).value);
        }).observe({ type: 'layout-shift', buffered: true });
      });
      await page.setViewportSize({ width: 360, height: 740 });
      await open(page);
      await settle(page);
      await expect(page.locator('.here')).toBeInViewport({ ratio: 1 });
      if (browserName !== 'chromium') return;
      const shifts = await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts);
      expect(shifts.reduce((sum, value) => sum + value, 0)).toBeLessThan(0.01);
    });

    for (const [width, height] of [
      [360, 740],
      [412, 915],
      [1280, 800],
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
  page.getByRole('heading', { level: 1, name: 'Instalar o UniOver' });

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
      await page.getByRole('link', { name: 'Instalar o UniOver' }).click();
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
      page.getByRole('link', { name: 'Baixar o App para Android' }).click(),
    ]);
    expect(new URL(download.url()).pathname).toBe('/instalar/uniover.apk');
    expect(download.suggestedFilename()).toBe('uniover.apk');
    await expect(page).toHaveURL(/\/instalar$/);
    await expect(page.locator('.steps').first().getByRole('listitem')).toHaveText([
      'Abra o arquivo baixado',
      'O Android pede para liberar instalações por este navegador: permita para ele',
      'Toque em Instalar',
    ]);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`shows the steps after the touch, all in view, ${colorScheme}`, async ({ page }) => {
      await page
        .context()
        .route(`**${app.android.url}`, (route) =>
          route.fulfill({ contentType: 'application/vnd.android.package-archive', body: 'app' }),
        );
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 360, height: 740 });
      await open(page);
      await page.getByRole('link', { name: 'Baixar o App para Android' }).click();
      const steps = page.locator('.next');
      await expect(steps.getByRole('listitem')).toHaveCount(3);
      await expect(steps).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('link', { name: 'Baixar de novo' })).toBeFocused();
      // With reduced motion nothing moves and nothing is lost.
      expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
      if (SHOTS) await screenshot(page, `${SHOTS}/Android-steps-${colorScheme}.png`);
    });
  }

  test('moves only by transform and opacity', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await open(page);
    await page.locator('.here .ui-btn').evaluate((link) => {
      link.addEventListener('click', (event) => event.preventDefault());
      (link as HTMLElement).click();
    });
    await expect(page.locator('.next li')).toHaveCount(3);
    const moved = await page.evaluate(() =>
      [...document.querySelectorAll('main, main *')]
        .flatMap((element) => element.getAnimations())
        .flatMap((animation) => (animation.effect as KeyframeEffect).getKeyframes())
        .flatMap((frame) => Object.keys(frame))
        .filter((key) => !/^(offset|computedOffset|easing|composite)$/.test(key)),
    );
    expect([...new Set(moved)].sort()).toEqual(['opacity', 'transform']);
  });

  test('has its code to check, opened with the keyboard', async ({ page }) => {
    await open(page);
    const check = page.getByText('Conferir o arquivo do Android');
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
    await offerInstall(page);
    await page.getByText('Prefere não baixar?').click();
    await page.getByRole('button', { name: 'Criar um atalho' }).click();
    await expect(page.locator('.here').getByRole('status')).toContainText(
      'Pronto. O UniOver já está na sua tela inicial.',
    );
    await expect(page.getByRole('link', { name: 'Baixar o App para Android' })).toBeVisible();
    await settle(page);
    await expectNoA11yViolations(page);
  });
});

test.describe('opened to replace the old web app on Android', () => {
  test.use({ userAgent: SYSTEMS[0].ua });
  const install = (page: Page) => page.getByRole('button', { name: 'Instalar', exact: true });

  test.beforeEach(async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.addInitScript(() => {
      if (!('onbeforeinstallprompt' in window)) {
        Object.defineProperty(window, 'onbeforeinstallprompt', { value: null });
      }
    });
    await page.goto('/instalar?trocar');
    await expect(page.locator('.steps').getByRole('listitem')).toHaveCount(2);
  });

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`updates in place, or installs once it is gone, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 360, height: 740 });
      await settle(page);
      // The old app is never removed on Android: that would sign the person out (ADR 0052).
      await expect(page.locator('.steps').getByRole('listitem')).toContainText([
        'Abra o UniOver pelo ícone',
        'Toque em OK',
      ]);
      await expect(page.locator('.steps')).toContainText('Nunca toque em Desinstalar');
      await expect(install(page)).toHaveCount(0);
      await expect(page.locator('a[href*=".apk"], a[download], details')).toHaveCount(0);
      await expectNoA11yViolations(page);
      if (SHOTS) await screenshot(page, `${SHOTS}/reinstall-wait-${colorScheme}.png`);

      await offerInstall(page);
      await expect(install(page)).toBeInViewport({ ratio: 1 });
      await expect(page.locator('.steps').getByRole('listitem')).toContainText([
        'Instale o UniOver novo',
      ]);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
      if (SHOTS) await screenshot(page, `${SHOTS}/reinstall-ready-${colorScheme}.png`);
      await page.setViewportSize({ width: 320, height: 568 });
      await expectNoHorizontalScroll(page);

      await install(page).click();
      await expect(page.locator('.here').getByRole('status')).toContainText('Pronto.');
      await expect(page.locator('a[href*=".apk"]')).toHaveCount(0);
    });
  }

  test('loads again by itself when the person comes back, and keeps the steps', async ({
    page,
  }) => {
    await Promise.all([
      page.waitForEvent('load'),
      page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))),
    ]);
    await expect(page).toHaveURL(/\/instalar\?trocar/);
    await expect(page.locator('.steps').getByRole('listitem')).toHaveCount(2);
    await offerInstall(page);
    await expect(install(page)).toBeVisible();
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

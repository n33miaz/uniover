import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from './auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from './fixtures';

const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-S711B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';
const APK = 'https://uniover.onrender.com/instalar/uniover.apk';
// Above `LAST_OLD_NAME_BUILD`: up to that build the screen of an outdated installation takes the place of the notice.
const CURRENT_NAME_BUILD = 17_806_145;

test.use({ serviceWorkers: 'block' });

let asked: number;
let minimum: string;

test.beforeEach(async ({ context }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app shell is an Android WebView');
  const identity: IdentityMock = await mockIdentityApi(context);
  identity.role = 'owner';
  identity.loggedIn = true;
  asked = 0;
  minimum = '0.0.0';
  await context.route('**/app-shell.json*', (route) => {
    asked++;
    return route.fulfill({ json: { android: { latest: '2.0.0', minimum, url: APK } } });
  });
});

const notice = (page: Page) => page.getByText('Nova versão do app disponível');

async function openHome(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
}

test.describe('inside the app shell', () => {
  test.use({ userAgent: `${BROWSER_UA} UniOverApp/1.0.0` });

  test('shows nothing to an older app that still works', async ({ page }) => {
    await openHome(page);
    await expect.poll(() => asked).toBe(1);
    await expect(page.locator('app-shell-update-banner')).toHaveCount(1);
    await expect(notice(page)).toHaveCount(0);
  });

  test('sends an app that does not download to the browser of the phone', async ({ page }) => {
    minimum = '1.5.0';
    await openHome(page);
    await expect(notice(page)).toBeVisible();
    const banner = page.locator('app-shell-update-banner');
    await expect(banner).toContainText(
      'Abra uniover.onrender.com/instalar no navegador do celular',
    );
    await expect(banner.getByRole('link')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
  });

  test('offers the download to an app too old to work', async ({ page }) => {
    await page.addInitScript((build) => {
      const info = async () => ({ version: 2, needsPermission: false, families: [], build });
      Object.assign(window, { Capacitor: { Plugins: { UniOverTv: { info } } } });
    }, CURRENT_NAME_BUILD);
    minimum = '1.5.0';
    await openHome(page);
    await expect(notice(page)).toBeVisible();
    const link = page.getByRole('link', { name: 'Baixar' });
    await expect(link).toHaveAttribute('href', APK);
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(page.locator('app-shell-update-banner').getByRole('button')).toHaveCount(0);
    await page.screenshot({ path: test.info().outputPath('notice.png') });
  });
});

test.describe('in a browser', () => {
  test.use({ userAgent: BROWSER_UA });

  test('shows nothing and asks for nothing', async ({ page }) => {
    await openHome(page);
    await expect(notice(page)).toHaveCount(0);
    expect(asked).toBe(0);
  });
});

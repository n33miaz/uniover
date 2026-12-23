import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from './auth/identity-mock';
import { expect, test } from './fixtures';

const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 14; SM-S711B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.0.0 Mobile Safari/537.36';
const APK = 'https://example.com/uniover-app.apk';

test.use({ serviceWorkers: 'block' });

let asked: number;

test.beforeEach(async ({ context }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app shell is an Android WebView');
  const identity: IdentityMock = await mockIdentityApi(context);
  identity.role = 'owner';
  identity.loggedIn = true;
  asked = 0;
  await context.route('**/app-shell.json*', (route) => {
    asked++;
    return route.fulfill({ json: { android: { latest: '2.0.0', minimum: '0.0.0', url: APK } } });
  });
});

const notice = (page: Page) => page.getByText('Nova versão do app disponível');

async function openHome(page: Page) {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
}

test.describe('inside the app shell', () => {
  test.use({ userAgent: `${BROWSER_UA} UniOverApp/1.0.0` });

  test('offers the newer app and stays dismissed for the session', async ({ page }) => {
    await openHome(page);
    await expect(notice(page)).toBeVisible();
    const link = page.getByRole('link', { name: 'Baixar' });
    await expect(link).toHaveAttribute('href', APK);
    await expect(link).toHaveAttribute('target', '_blank');
    await page.screenshot({ path: test.info().outputPath('notice.png') });

    await page.getByRole('button', { name: 'Agora Não' }).click();
    await expect(notice(page)).toHaveCount(0);

    await page.reload();
    await expect.poll(() => asked).toBe(2);
    await expect(notice(page)).toHaveCount(0);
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

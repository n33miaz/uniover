import { Page } from '@playwright/test';
import app from '../../public/instalar/app.json';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { ANDROID, DESKTOP_SITE, Device, IPHONE, WINDOWS, useDevice } from './device';

// The simulated API lives in the routes of the page, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

/** Folder of the images to look at; without the variable the test only measures. */
const SHOTS = process.env['INSTALL_SHOTS'];
const SMALL = { width: 360, height: 640 };

let identity: IdentityMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

const ready = (page: Page) => page.getByRole('heading', { level: 1, name: 'Tudo pronto' });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const download = (page: Page) => page.getByRole('link', { name: 'Baixar o app' });

async function accept(page: Page, device: Device, module = ''): Promise<string> {
  await useDevice(page, device);
  const { token } = identity.seedInvite();
  await page.goto(`/convite${module && `?m=${module}`}#${token}`);
  await page.getByLabel('E-mail').fill(GUEST.email);
  await page.getByLabel('Senha', { exact: true }).fill(GUEST.password);
  await page.getByLabel('Repita a senha').fill(GUEST.password);
  await button(page, 'Continuar').click();
  await expect(ready(page)).toBeVisible();
  return token;
}

for (const [name, device] of [
  ['android', ANDROID],
  ['android-in-app', { ...ANDROID, userAgent: `${ANDROID.userAgent} Instagram 340.0` }],
  ['iphone', IPHONE],
  ['windows', WINDOWS],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`${name}: the last step fits 360 wide, accessible, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.setViewportSize(SMALL);
      await accept(page, device);
      await settle(page);
      await expect(page.locator('app-invite-ready .primary')).toHaveCount(1);
      await expect(page.locator('app-invite-ready .primary')).toBeInViewport({ ratio: 1 });
      await expectNoHorizontalScroll(page);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
      if (SHOTS) {
        await screenshot(page, `${SHOTS}/invite-${name}-${colorScheme}.png`, { fullPage: true });
      }
    });
  }
}

test.describe('Android', () => {
  test('downloads the file at once and stays until the person chooses', async ({ page }) => {
    // The file is only in the published image: the answer of the server is simulated here.
    await page
      .context()
      .route(`**${app.android.url}`, (route) =>
        route.fulfill({ contentType: 'application/vnd.android.package-archive', body: 'the app' }),
      );
    await accept(page, ANDROID, 'tv');
    const [file] = await Promise.all([page.waitForEvent('download'), download(page).click()]);
    expect(file.suggestedFilename()).toBe(app.android.file);
    await expect(page.getByRole('list').getByRole('listitem')).toHaveCount(3);

    // Longer than the time after which the other devices go on alone.
    await page.waitForTimeout(1_500);
    await expect(ready(page)).toBeVisible();
    await button(page, 'Usar no navegador').click();
    await expect(page).toHaveURL(/\/tv\/?$/);
  });

  test('a reload keeps the step, and going back never returns to the form', async ({ page }) => {
    await page.goto('/entrar');
    const token = await accept(page, ANDROID, 'tv');
    await page.reload();
    await expect(ready(page)).toBeVisible();
    await expect(download(page)).toBeVisible();
    const kept = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state, location.href]),
    );
    for (const secret of [token, GUEST.password, GUEST.email]) expect(kept).not.toContain(secret);

    await button(page, 'Usar no navegador').click();
    await expect(page).toHaveURL(/\/tv\/?$/);
    await page.goBack();
    await expect(page).not.toHaveURL(/\/tv\/?$/);
    await expect(page.getByLabel('Repita a senha')).toHaveCount(0);
  });

  test('is used with the keyboard, from the text that the screen reader hears', async ({
    page,
  }) => {
    await accept(page, ANDROID);
    await expect(page.locator('app-invite-ready .copy')).toBeFocused();
    await expect(page.locator('app-invite-ready').getByRole('status')).toContainText(
      'Sua conta está criada.',
    );
    await page.keyboard.press('Tab');
    await expect(download(page)).toBeFocused();
    await page.keyboard.press('Tab');
    if (await button(page, 'Abrir o app').count()) await page.keyboard.press('Tab');
    await expect(button(page, 'Usar no navegador')).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/$/);
  });

  test('opens the app and, without it, comes back to the step', async ({ page, context }) => {
    test.skip(
      test.info().project.name !== 's23-fe',
      'only a Chromium browser on Android opens apps',
    );
    // A person's browser: under automation nothing is handed over.
    await page.addInitScript(() =>
      Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }),
    );
    const intents: string[] = [];
    const cdp = await context.newCDPSession(page);
    await cdp.send('Page.enable');
    cdp.on('Page.frameRequestedNavigation', ({ url }) => {
      if (url.startsWith('intent:')) intents.push(url);
    });

    const token = await accept(page, ANDROID, 'tv');
    await button(page, 'Abrir o app').click();
    await expect.poll(() => intents).toHaveLength(1);
    expect(intents[0]).toMatch(
      /^intent:\/\/[^/]+\/tv#Intent;scheme=https;package=br\.uniover\.app;/,
    );
    const address = decodeURIComponent(intents[0]);
    for (const secret of [token, GUEST.password, GUEST.email])
      expect(address).not.toContain(secret);

    // What the browser does with this address when the package is not installed.
    await page.goto(/S\.browser_fallback_url=([^;]*);/.exec(address)![1]);
    await expect(page.getByText('O app ainda não está neste aparelho.')).toBeVisible();
    await expect(page).toHaveURL(/\/convite$/);
    await expect(download(page)).toBeVisible();
    await button(page, 'Usar no navegador').click();
    await expect(page).toHaveURL(/\/tv\/?$/);
  });
});

test('iPhone: tells the computer and nothing in the page is about a download', async ({ page }) => {
  await accept(page, IPHONE, 'tv');
  const host = new URL(page.url()).host;
  const step = page.locator('app-invite-ready');
  await expect(step).toContainText(`abra ${host} e entre com este mesmo e-mail`);
  await expect(step).toContainText(`${host}/conectar`);
  const said = await page.evaluate(() =>
    [document.body.innerText, ...[...document.links].map((link) => link.outerHTML)].join('\n'),
  );
  expect(said).not.toMatch(/\bapp\b|aplicativo|baix|download|instal|apk/i);
  await page.waitForTimeout(1_500);
  await button(page, 'Continuar').click();
  await expect(page).toHaveURL(/\/tv\/?$/);
});

test('Windows: goes on here, or to the page that connects this computer', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await accept(page, WINDOWS);
  await expect(download(page)).toHaveCount(0);
  await page.getByRole('link', { name: 'Conectar Este Computador' }).click();
  await expect(page).toHaveURL(/\/conectar$/);
  await page.goBack();
  await expect(ready(page)).toBeVisible();
  await button(page, 'Continuar').click();
  await expect(page).toHaveURL(/\/$/);
});

test('the site for computers on a phone: no download, and goes on alone', async ({ page }) => {
  await accept(page, DESKTOP_SITE);
  await expect(download(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

for (const module of ['', 'tv']) {
  test(`the form keeps its button in sight with the keyboard open, ${module || 'no'} module`, async ({
    page,
  }) => {
    await page.setViewportSize(SMALL);
    await page.goto(`/convite${module && `?m=${module}`}#${identity.seedInvite().token}`);
    await expect(button(page, 'Continuar')).toBeInViewport({ ratio: 1 });
    if (SHOTS) await screenshot(page, `${SHOTS}/invite-form-${module || 'any'}.png`);
    for (const label of ['E-mail', 'Senha', 'Repita a senha']) {
      const field = page.getByLabel(label, { exact: true });
      await field.focus();
      // The keyboard of a phone this size leaves a little more than half of the screen.
      await page.setViewportSize({ width: SMALL.width, height: 350 });
      await expect(field).toBeInViewport({ ratio: 1 });
      await expect(button(page, 'Continuar')).toBeInViewport({ ratio: 1 });
      await field.fill(label === 'E-mail' ? GUEST.email : GUEST.password);
      await expect(button(page, 'Continuar')).toBeInViewport({ ratio: 1 });
      await page.setViewportSize(SMALL);
    }
    await expectNoHorizontalScroll(page);
  });
}

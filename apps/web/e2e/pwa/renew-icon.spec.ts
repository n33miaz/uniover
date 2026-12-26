import { BrowserContext, Page, devices } from '@playwright/test';
import { mockIdentityApi, newQrServer } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';

// An old installation of an iPhone gets the new name and icon in a new one, which signs in by a code (ADR 0055).
const USER_AGENT = devices['iPhone 12'].userAgent;
test.use({ serviceWorkers: 'block', viewport: { width: 390, height: 844 }, userAgent: USER_AGENT });

const NEW_ICON = '/?uniover_app=root&uniover_rev=2';

async function installed(context: BrowserContext) {
  await context.addInitScript(() => {
    Object.defineProperty(navigator, 'standalone', { value: true });
    const original = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query === '(display-mode: standalone)'
        ? ({
            ...original(query),
            matches: true,
            addEventListener: () => undefined,
          } as MediaQueryList)
        : original(query);
  });
}

/** The person moves between the two apps: the one left behind is hidden. */
async function show(page: Page, visible: boolean) {
  await page.evaluate(
    (state) => {
      Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    },
    visible ? 'visible' : 'hidden',
  );
}

const row = (page: Page) => page.getByRole('button', { name: 'Atualizar Nome e Ícone' });
const sheet = (page: Page) => page.getByRole('dialog', { name: 'Atualizar Nome e Ícone' });

test('the old app shows the row only in Ajustes, and its sheet has the steps', async ({
  context,
  page,
}, testInfo) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await installed(context);
  await page.goto('/?uniover_app=root');
  await expect(page.locator('[data-screen-ready]').first()).toBeVisible();
  await expect(row(page)).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.goto('/ajustes/aparencia');
  await row(page).click();
  await expect(sheet(page).getByRole('listitem')).toHaveCount(6);
  await expect(sheet(page)).toContainText('/instalar');
  await expect(sheet(page).getByRole('listitem').last()).toContainText(
    'Só então remova o app antigo',
  );
  await expectNoHorizontalScroll(page);
  await screenshot(page, testInfo.outputPath('sheet.png'));
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
});

test('a current installation has no row', async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await installed(context);
  await page.goto(NEW_ICON);
  await page.goto('/ajustes/aparencia');
  await expect(page.locator('[data-screen-ready="settings-appearance"]')).toBeVisible();
  await expect(row(page)).toHaveCount(0);
});

test('the new app signs in with its code and the old one stays signed in', async ({
  browser,
  context,
  page,
}, testInfo) => {
  const qr = newQrServer();
  const oldIdentity = await mockIdentityApi(context, { qr });
  oldIdentity.loggedIn = true;
  await installed(context);
  const other = await browser.newContext({
    serviceWorkers: 'block',
    userAgent: USER_AGENT,
    viewport: { width: 390, height: 844 },
  });
  const newIdentity = await mockIdentityApi(other, { qr });
  await installed(other);
  const fresh = await other.newPage();

  await fresh.goto(NEW_ICON);
  await fresh.getByRole('link', { name: 'Entrar', exact: true }).first().click();
  await fresh.getByRole('button', { name: 'Entrar pelo App Antigo' }).click();
  const code = fresh.locator('.code');
  await expect(code).toBeVisible();
  await expect(fresh.getByRole('alert')).toHaveCount(0);
  await screenshot(fresh, testInfo.outputPath('code.png'));
  const shown = (await code.textContent())!;
  expect(shown).not.toContain(qr.requests[0].secret);
  await show(fresh, false);

  await page.goto('/?uniover_app=root');
  await page.goto('/ajustes/aparencia');
  await row(page).click();
  await sheet(page).getByRole('textbox').fill(shown);
  await sheet(page).getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('heading', { name: 'Entrar no app novo?' })).toBeVisible();
  await screenshot(page, testInfo.outputPath('approve.png'));
  await page.getByRole('button', { name: 'Confirmar' }).click();
  await expect(page.getByRole('heading', { name: 'App Novo Liberado' })).toBeVisible();

  await show(fresh, true);
  await fresh.getByRole('button', { name: 'Confirmar Entrada' }).click();
  await expect(fresh).not.toHaveURL(/entrar/);
  expect(newIdentity.loggedIn).toBe(true);
  expect(qr.requests[0].status).toBe('consumed');

  await page.goto('/ajustes/aparencia');
  await expect(row(page)).toBeVisible();
  expect(oldIdentity.loggedIn).toBe(true);
  await other.close();
});

import type { BrowserContext, Page } from '@playwright/test';
import { mockIdentityApi } from './auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from './fixtures';
import { expectNoA11yViolations, settle, smallTargets } from './screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from './tv/tv-mock';
import { PC, ROBOT, ROOM, installFakeVacuum, mockVacuumApi } from './vacuum-mock';

// The API is mocked by Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SEALED = 'texto-selado-sintetico';
const OFFER = { transferId: 't1', publicKey: 'ponto' };
const OWN = [
  { slug: 'pc-sala', name: 'Sala', connected: true },
  { slug: 'pc-long', name: 'Computador do Escritório da Casa de Praia', connected: true },
  { slug: 'pc-quarto', name: 'Quarto', connected: false },
];

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await context.route('**/api/v1/devices/agents/own', (route) => route.fulfill({ json: OWN }));
});

/** The app that gives the key: the window of the code is its own, and ends at once. */
async function installGivingApp(context: BrowserContext) {
  await installFakeVacuum(context, { units: [ROOM] });
  await context.addInitScript((sealed) => {
    const { Capacitor } = window as unknown as {
      Capacitor: { Plugins: { UniOverVacuum: Record<string, unknown> } };
    };
    Object.assign(Capacitor.Plugins.UniOverVacuum, {
      info: async () => ({ version: 3, needsPermission: false }),
      accountHash: async ({ id }: { id: string }) => ({ hash: `h-${id}` }),
      giveKey: async () => ({ sealed }),
    });
  }, SEALED);
}

const sheetOf = (page: Page) => page.getByRole('dialog', { name: 'Usar pelo PC' });

async function openSheet(page: Page) {
  await page.goto('/aspirador');
  await expect(page.locator('.state')).toBeVisible();
  await expect(page.locator('app-update-skeleton .ui-skeleton')).toHaveCount(0);
  await page.getByRole('button', { name: 'Mais opções' }).press('Enter');
  await page.getByRole('button', { name: 'Usar pelo PC' }).press('Enter');
  await expect(sheetOf(page).getByRole('listitem').first()).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
}

test('gives the key to a PC, and the page reads the robots again', async ({ context, page }) => {
  await installGivingApp(context);
  const robots = await mockVacuumApi(context, { robots: [{ ...ROBOT, carriers: [] }] });
  const bodies: unknown[] = [];
  await context.route(/\/vacuum\/robots(\/r1\/carriers.*)?$/, (route) => {
    const request = route.request();
    if (request.method() === 'GET') return route.fallback();
    bodies.push(request.postDataJSON());
    if (request.method() === 'PUT') {
      robots.robots = [ROBOT];
      return route.fulfill({ status: 204 });
    }
    return route.fulfill({ json: request.url().endsWith('/carriers') ? OFFER : ROBOT });
  });
  await openSheet(page);
  const sheet = sheetOf(page);
  await sheet.getByRole('button', { name: 'Entregar a Chave ao PC Sala' }).press('Enter');
  await expect(sheet.getByText('Com a chave desde 1 de janeiro de 2027')).toBeVisible();
  expect(bodies).toEqual([
    { name: 'Smart 700', hash: 'h-n1' },
    { agentId: 'pc-sala' },
    { transferId: 't1', sealed: SEALED },
  ]);
  await expect(sheet.getByRole('button', { name: 'Tirar do PC Sala' })).toBeFocused();

  const before = robots.requests.length;
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => robots.requests.slice(before)).toContain('GET');
  await expect(page.getByRole('button', { name: 'Mais opções' })).toBeFocused();
});

test('a browser takes the key away, and says where to give it', async ({ context, page }) => {
  const robots = await mockVacuumApi(context);
  await context.route('**/vacuum/robots/r1/carriers/pc-sala', (route) => {
    expect(route.request().method()).toBe('DELETE');
    robots.robots = [{ ...ROBOT, carriers: [] }];
    return route.fulfill({ status: 204 });
  });
  await openSheet(page);
  const sheet = sheetOf(page);
  await expect(sheet.getByText('abra uma vez o app no celular que conectou')).toBeVisible();
  await expect(sheet.getByRole('button', { name: /Entregar a Chave/ })).toHaveCount(0);
  await sheet.getByRole('button', { name: 'Tirar do PC Sala' }).click();
  await expect(sheet.getByText('Com a chave desde')).toHaveCount(0);
  await expect(sheet.getByRole('button', { name: /Tirar do PC/ })).toHaveCount(0);
});

for (const colorScheme of ['light', 'dark'] as const)
  for (const [width, height] of [
    [360, 640],
    [768, 1024],
    [1280, 800],
  ] as const)
    test(`the sheet is readable, ${width} ${colorScheme}`, async ({ context, page }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height });
      await installGivingApp(context);
      const carriers = [
        PC,
        { ...PC, agentId: 'pc-long', name: OWN[1].name, state: 'key_changed' },
        { ...PC, agentId: 'pc-quarto', name: 'Quarto', state: 'removing' },
      ];
      await mockVacuumApi(context, { robots: [{ ...ROBOT, carriers }] });
      await openSheet(page);
      await expect(sheetOf(page).getByText('Se este PC foi perdido ou vendido')).toBeVisible();
      await settle(page);
      await expectNoHorizontalScroll(page);
      expect(
        await sheetOf(page).evaluate((sheet) => sheet.scrollWidth - sheet.clientWidth),
      ).toBeLessThanOrEqual(0);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    });

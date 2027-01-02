import type { Page } from '@playwright/test';
import { type IdentityMock, mockIdentityApi } from './auth/identity-mock';
import { type FamilyMock, mockFamilyApi, person } from './family/family-mock';
import { expect, expectNoHorizontalScroll, test } from './fixtures';
import { expectNoA11yViolations, settle, smallTargets } from './screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from './tv/tv-mock';
import {
  HOLDER,
  RECEIVED,
  ROBOT,
  ROOM,
  calls,
  installFakeVacuum,
  mockVacuumApi,
} from './vacuum-mock';

// The API is mocked by Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SCREENS = (['light', 'dark'] as const).flatMap((colorScheme) =>
  ([360, 1280] as const).map((width) => ({
    colorScheme,
    width,
    height: width === 360 ? 640 : 800,
  })),
);

let identity: IdentityMock;
let family: FamilyMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  family = await mockFamilyApi(context, identity);
  family.others = [{ members: [person(HOLDER, 'Bia', { isOwner: true })] }];
});

const menu = (page: Page) => page.getByRole('button', { name: 'Mais opções' });
const key = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const inThreeDays = () => {
  const end = new Date();
  end.setDate(end.getDate() + 3);
  end.setHours(23, 59, 0, 0);
  return end.toISOString();
};

async function open(page: Page, name: string) {
  await page.goto('/aspirador');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  await expect(page.locator('.state')).toBeVisible();
  await expect(page.locator('app-update-skeleton .ui-skeleton')).toHaveCount(0);
}

async function expectReadable(page: Page) {
  await settle(page);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

test('in the app, each robot keeps its own way', async ({ context, page }) => {
  await installFakeVacuum(context, { units: [ROOM] });
  const api = await mockVacuumApi(context, { robots: [RECEIVED] });
  await open(page, 'Smart 700');
  await page.getByRole('button', { name: 'Smart 700, trocar de robô' }).click();
  await page.getByRole('button', { name: /Robô da Bia/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await key(page, 'Limpar').click();
  await expect(page.locator('.state')).toHaveText('Limpando');
  expect(api.requests.filter((one) => one.startsWith('POST'))).toEqual(['POST r9/commands']);
  expect((await calls(page)).filter(([method]) => method === 'command')).toEqual([]);
});

for (const ended of [404, 403] as const)
  test(`the end of the access answered with ${ended} is told, and then the page closes`, async ({
    context,
    page,
  }) => {
    const api = await mockVacuumApi(context, { robots: [RECEIVED] });
    await open(page, 'Robô da Bia');
    await menu(page).press('Enter');
    api.ended = ended;
    await page.getByRole('button', { name: 'Achar o Robô' }).press('Enter');
    await expect(page.getByRole('alert')).toHaveText('Seu acesso acabou.');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(menu(page)).toHaveCount(0);
    await expect(key(page, 'Tentar de Novo')).toBeFocused();
    api.robots = [];
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('article[data-module="tv"]')).toBeVisible();
    await expect(page.locator('article[data-module="vacuum"]')).toHaveCount(0);
  });

for (const { colorScheme, width, height } of SCREENS) {
  test(`a received robot is readable, ${width} ${colorScheme}`, async ({ context, page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height });
    const robots = [{ ...RECEIVED, until: inThreeDays() }, { ...ROBOT }];
    const api = await mockVacuumApi(context, { robots });
    await open(page, 'Robô da Bia');
    const whose = page.locator('app-received-from');
    await expect(whose).toHaveText(/^\s*De Bia\s+Até .+, 23h59\s*$/);
    await expectReadable(page);
    expect((await whose.boundingBox())!.height).toBeLessThan(28);

    // What happens to a command comes under it, and the ring stays where it is.
    const ring = page.locator('app-vacuum-ring');
    const before = await ring.boundingBox();
    await key(page, 'Limpar').click();
    await expect(page.getByText('Confirmado pelo robô')).toBeVisible();
    expect(await ring.boundingBox()).toEqual(before);

    await menu(page).click();
    const sheet = page.getByRole('dialog', { name: 'Mais' });
    await expect(sheet.getByRole('button', { name: 'Achar o Robô' })).toBeVisible();
    await expect(sheet.getByText(/Usar pelo PC|Conectar|Esquecer/)).toHaveCount(0);
    await expectReadable(page);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);

    await page.getByRole('button', { name: 'Robô da Bia, trocar de robô' }).click();
    await expect(page.getByRole('dialog').locator('app-received-from')).toHaveCount(1);
    await expectReadable(page);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);

    api.refuse = 'agent_offline';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('alert')).toContainText('O PC está desligado.');
    await expect(menu(page)).toHaveCount(0);
    await expect(whose).toBeVisible();
    await expectReadable(page);

    // Only the holder can give the key again, and who received the robot is told so.
    api.refuse = 'not_paired';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('alert')).toContainText(
      'O dono do robô precisa entregar a chave de novo.',
    );
    await expectReadable(page);

    api.ended = 404;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.getByRole('alert')).toHaveText('Seu acesso acabou.');
    await expect(whose).toHaveCount(0);
    await expectReadable(page);
  });

  test(`"Família" offers the robots, ${width} ${colorScheme}`, async ({ context, page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width, height });
    const things = [
      { id: '00000000-0000-4000-8000-000000000151', name: 'Robô da Sala' },
      { id: '00000000-0000-4000-8000-000000000152', name: 'Robô do Quarto' },
    ];
    await context.route('**/api/v1/identity/household/things', (route) =>
      route.fulfill({ json: [{ module: 'module:vacuum', scopes: ['use'], things }] }),
    );
    await page.goto('/familia/convidar');
    await expect(page.getByRole('switch', { name: 'Todos os aspiradores' })).toBeVisible();
    const tile = page.locator('app-module-icon').first();
    await expect(tile.locator('path')).toHaveCount(3);
    await page.getByRole('button', { name: 'Escolher aspiradores' }).click();
    await expect(page.getByRole('switch', { name: 'Robô do Quarto' })).toBeVisible();
    await expectReadable(page);
  });
}

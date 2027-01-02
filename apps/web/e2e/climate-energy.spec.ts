import type { Page } from '@playwright/test';
import { makeEnergy } from '../src/app/modules/climate/climate-energy-test-kit';
import { allQuick } from '../src/app/modules/climate/climate-test-kit';
import { mockIdentityApi } from './auth/identity-mock';
import { ClimateMock, mockClimateApi } from './climate-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from './fixtures';
import { expectNoA11yViolations, settle, smallTargets } from './screens/screen-helpers';
import { installFakeEventSource } from './tv/tv-mock';

// The API is mocked by Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let climate: ClimateMock;

/** A whole month of made-up days before the present one. */
function month() {
  const days: Record<string, number> = {};
  for (let day = 1; day <= 30; day++)
    days[`2026-09-${String(day).padStart(2, '0')}`] = 2000 + ((day * 700) % 4100);
  for (let day = 1; day <= 12; day++)
    days[`2026-10-${String(day).padStart(2, '0')}`] = 1500 + ((day * 900) % 5300);
  const sum = (prefix: string) =>
    Object.entries(days)
      .filter(([day]) => day.startsWith(prefix))
      .reduce((total, [, wh]) => total + wh, 0);
  return makeEnergy('Estudo', {
    days: Object.entries(days).map(([day, wh]) => ({ day, wh })),
    monthWh: sum('2026-10'),
    previousMonthWh: sum('2026-09'),
    readUntil: '2026-10-12',
  });
}

test.beforeEach(async ({ context, page }) => {
  (await mockIdentityApi(context)).loggedIn = true;
  climate = await mockClimateApi(context);
  climate.units = [allQuick()];
  climate.energy = { price: null, permission: null, units: [month()] };
  await installFakeEventSource(page);
});

async function openEnergy(page: Page) {
  await page.goto('/ar');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Estudo');
  await expect(page.locator('app-update-skeleton .ui-skeleton')).toHaveCount(0);
  await page.getByRole('button', { name: 'Mais opções' }).click();
  await page.getByRole('button', { name: /^Consumo Este mês/ }).click();
  await settle(page);
  return page.getByRole('dialog', { name: 'Consumo de Estudo' });
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const [width, height] of [
    [360, 640],
    [768, 1024],
    [1280, 800],
  ] as const) {
    test(`the energy and its cost are readable, ${width} px, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height });
      const sheet = await openEnergy(page);
      await sheet.getByLabel('Preço do kWh (R$)').fill('0,92');
      await sheet.getByRole('button', { name: 'Salvar' }).click();
      await expect(sheet.locator('.sum')).toContainText('R$');
      await expect(sheet.getByText(/^\s*Estimativa/)).toBeVisible();
      expect(climate.energy.price).toBe(0.92);
      await settle(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoHorizontalScroll(page);
      expect(await sheet.evaluate((node) => node.scrollWidth - node.clientWidth)).toBe(0);
      await expectNoA11yViolations(page);
      const pictures = process.env['CLIMATE_PICTURES'];
      if (pictures) await screenshot(page, `${pictures}/energy-${width}-${colorScheme}.png`);
    });
  }
}

test('the row arrives in "Mais" without moving what is under it', async ({ page }) => {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/v1/climate/energy', async (route) => {
    await held;
    await route.fallback();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/ar');
  await page.getByRole('button', { name: 'Mais opções' }).click();
  const share = page.getByRole('link', { name: 'Compartilhar' });
  await settle(page);
  const before = await share.boundingBox();
  release();
  await expect(page.getByRole('button', { name: /^Consumo/ })).toBeVisible();
  await settle(page);
  expect(await share.boundingBox()).toEqual(before);
});

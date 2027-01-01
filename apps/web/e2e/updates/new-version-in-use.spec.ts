import type { Page } from '@playwright/test';
import { expect, test, waitForServiceWorkerControl } from '../fixtures';
import { openKeys } from '../pc/pc-keys';
import { SWITCH_TIMEOUT_MS, markPage, samePage, uncovered, useRestartServer } from './restart-kit';

/**
 * A new version arrives while somebody is in the middle of something: no reload cuts it, nothing is lost, and the version
 * enters by itself once the person is done. The fields made up by the test and the PC on the screen are in
 * `e2e/pwa/auto-update.spec.ts` and `e2e/update/silent-update.spec.ts`; here the person uses the real screens.
 */
const server = useRestartServer();
test.describe.configure({ timeout: 120_000 });

/** Past `AUTO_APPLY_IDLE_MS`, and one try of `AUTO_APPLY_RETRY_MS`: together, an unheld version would have entered. */
const IDLE_MS = 10_500;
const RETRY_MS = 3_100;

async function open(page: Page, path: string): Promise<void> {
  await page.goto(`${server.origin}${path}`);
  await waitForServiceWorkerControl(page);
  await uncovered(page);
  await markPage(page);
}

/** The deploy happens and the new worker is installed, waiting for its moment. */
async function newVersionWaits(page: Page): Promise<void> {
  await server.ask('/set?version=b');
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())?.update();
  });
  await expect
    .poll(
      () => page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting),
      { message: 'the new version arrived and waits', timeout: SWITCH_TIMEOUT_MS },
    )
    .toBe(true);
}

/** The screen is left alone for long enough; the clock jumps over the wait, one try at a time. */
async function leaveAlone(page: Page): Promise<void> {
  await page.clock.fastForward(IDLE_MS);
  for (let i = 0; i < 4; i++) await page.clock.fastForward(RETRY_MS);
}

/** The PC page on show counts as in use the whole time (`DirectChannel.pcInUse`): the person goes back to the home first. */
const leaveThePc = (page: Page) =>
  page.evaluate(() => {
    history.pushState({}, '', '/');
    window.dispatchEvent(new PopStateEvent('popstate'));
  });

const newVersionEnters = (page: Page) =>
  expect
    .poll(() => samePage(page), {
      message: 'the new version entered by itself',
      timeout: SWITCH_TIMEOUT_MS,
    })
    .toBe(false);

/** Presses and keeps the finger on a key. */
async function holdDown(page: Page, name: string): Promise<void> {
  const box = (await page.getByRole('button', { name, exact: true }).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
}

test('every letter typed on the PC arrives once and in order while the version arrives', async ({
  page,
}) => {
  await open(page, '/pc/');
  await openKeys(page);
  const typed = 'uma frase longa que atravessa a chegada da nova';
  const field = page.locator('app-pc-live-keyboard').locator('input, textarea').first();
  const typing = field.pressSequentially(typed, { delay: 120 });
  await newVersionWaits(page);
  await typing;
  const arrived = async () =>
    (await server.ask()).delivered.map(({ body }) => String(body?.['text'] ?? '')).join('');
  await expect.poll(arrived).toBe(typed);
  expect(await samePage(page)).toBe(true);
  await leaveThePc(page);
  await newVersionEnters(page);
  expect(await arrived()).toBe(typed);
});

test('a name being edited in the settings is kept until the person leaves it as it was', async ({
  page,
}) => {
  await page.clock.install();
  await open(page, '/ajustes/perfil');
  const field = page.locator('input[type="text"], input:not([type])').first();
  const saved = await field.inputValue();
  await field.fill('Nome pela metade');
  await newVersionWaits(page);
  await leaveAlone(page);
  expect(await samePage(page)).toBe(true);
  await expect(field).toHaveValue('Nome pela metade');

  await field.fill(saved);
  await newVersionEnters(page);
});

for (const [name, path, key] of [
  ['the PC', '/pc/', 'Apagar'],
  ['the TV', '/tv/', 'Aumentar o volume'],
] as const) {
  test(`a key held on ${name} is not cut by the version`, async ({ page }) => {
    await open(page, path);
    if (path === '/pc/') await openKeys(page);
    await holdDown(page, key);
    await expect.poll(async () => (await server.ask()).delivered.length).toBeGreaterThan(1);
    await newVersionWaits(page);
    const before = (await server.ask()).delivered.length;
    // In real time: the repetition of the key is part of what is measured.
    await page.waitForTimeout(IDLE_MS + 2 * RETRY_MS);
    const held = await samePage(page);
    const repeated = (await server.ask()).delivered.length - before;
    await page.mouse.up();
    expect(repeated, 'the key was repeating').toBeGreaterThan(5);
    // Known defect: between two sends of a held key the TV remote counts as idle, and the page reloads under the finger.
    if (path === '/tv/') test.fail();
    expect(held, 'no reload under the finger').toBe(true);
    if (path === '/pc/') await leaveThePc(page);
    await newVersionEnters(page);
  });
}

for (const [name, path] of [
  ['the PC', '/pc/'],
  ['the TV', '/tv/'],
] as const) {
  test(`a sheet open on ${name} stays until the person closes it`, async ({ page }) => {
    await page.clock.install();
    await open(page, path);
    await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
    const sheet = page.locator('dialog[open]');
    await expect(sheet).toBeVisible();
    await newVersionWaits(page);
    await leaveAlone(page);
    expect(await samePage(page)).toBe(true);
    await expect(sheet).toBeVisible();

    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    if (path === '/pc/') await leaveThePc(page);
    await newVersionEnters(page);
  });
}

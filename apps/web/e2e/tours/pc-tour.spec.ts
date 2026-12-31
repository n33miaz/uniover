import type { Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { PcMock, mockPcApi } from '../pc/pc-mock';
import { installFakeRtc } from '../pc/rtc-fake';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';

// The API is simulated by routes that do not see what goes through the service worker. Here the tour is on (every other
// spec starts with it already seen).
test.use({ serviceWorkers: 'block', toursSilenced: false, actionTimeout: 20_000 });

const PAD = ['A tela é o mouse', 'Arraste para mover. Um toque clica, dois dedos rolam.'];
const SWITCH = ['Mouse ou Tela', 'Em Tela você vê o PC e toca direto nele.'];
const KEYS = ['Teclado, setas, atalhos, mídia e transferência', 'Abrem por cima, sem sair daqui.'];
const POWER = ['Energia do PC', 'Desligue ou reinicie o PC daqui.'];
const EVERYTHING = [PAD, SWITCH, KEYS, POWER];

let identity: IdentityMock;
let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  // The clock is the page's own, so "it does not open" is proved by running the time forward, never by waiting.
  await page.clock.install();
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  // The PC where the four steps are true: clipboard, a screen that takes the touch, and restart.
  pc.status = {
    ...pc.status,
    capabilities: ['pc.clipboard.v1', 'pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1', 'pc.power.v2'],
  };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

const tour = (page: Page) => page.locator('app-tour-card dialog');
const press = (page: Page, name: string) =>
  tour(page).getByRole('button', { name, exact: true }).click();
const menuButton = (page: Page) =>
  page.locator('header.head').getByRole('button', { name: 'Mais opções', exact: true });
const entry = (page: Page) =>
  page
    .getByRole('dialog', { name: 'Mais opções' })
    .getByRole('button', { name: 'Ver o Tour', exact: true });

/** The mouse of a connected PC: what every visit waits for before looking for the tour. */
async function visit(page: Page) {
  await page.goto('/pc');
  await expect(page.locator('.pc[data-phase="ready"] app-pc-mouse-page .pad')).toBeVisible();
}

/** Time enough for every try of the tour, with none opening it. */
async function expectNoTour(page: Page) {
  await page.clock.runFor(5000);
  await expect(tour(page)).toHaveCount(0);
}

async function expectStep(page: Page, [title, text]: string[], index: number, total: number) {
  const heading = tour(page).getByRole('heading', { level: 2 });
  await expect(heading).toHaveText(new RegExp(`${title}\\s*$`));
  if (total > 1) await expect(heading).toContainText(`Passo ${index} de ${total}`);
  await expect(heading).toBeFocused();
  await expect(tour(page)).toHaveAccessibleDescription(text);
  await expect(tour(page).locator('.ring')).toBeVisible();
}

/** The whole card stays on the screen, even beside a pad that takes most of it. */
async function expectCardOnScreen(page: Page) {
  const card = (await tour(page).locator('.card').boundingBox())!;
  const screen = page.viewportSize()!;
  expect(card.x).toBeGreaterThanOrEqual(0);
  expect(card.y).toBeGreaterThanOrEqual(0);
  expect(card.x + card.width).toBeLessThanOrEqual(screen.width);
  expect(card.y + card.height).toBeLessThanOrEqual(screen.height);
}

test('the first visit explains the control, and the next ones never do by themselves', async ({
  page,
}) => {
  await visit(page);
  for (const [at, step] of EVERYTHING.entries()) {
    await expectStep(page, step, at + 1, EVERYTHING.length);
    await settle(page);
    await expectCardOnScreen(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await press(page, at < EVERYTHING.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);
  // Reading about a control never uses it.
  expect(pc.requests.filter((r) => ['/power', '/click', '/pointer'].includes(r.path))).toEqual([]);

  await visit(page);
  await expectNoTour(page);
  await menuButton(page).click();
  await expect(entry(page)).toBeVisible();
  await expect(entry(page)).not.toHaveClass(/fresh/);
});

test('a reload in the middle leaves a dot in the menu, and "Ver o Tour" opens it again', async ({
  page,
}) => {
  await visit(page);
  await expectStep(page, PAD, 1, 4);
  await press(page, 'Próximo');
  await expectStep(page, SWITCH, 2, 4);

  await visit(page);
  await expectNoTour(page);
  await menuButton(page).click();
  await expect(entry(page)).toHaveClass(/fresh/);
  await entry(page).click();
  await expectStep(page, PAD, 1, 4);
  expect(await page.locator('dialog[open]').count()).toBe(1);

  await press(page, 'Pular');
  await expect(tour(page)).toHaveCount(0);
  await expect(menuButton(page)).toBeFocused();
  await menuButton(page).click();
  await expect(entry(page)).toBeVisible();
  await expect(entry(page)).not.toHaveClass(/fresh/);
});

test('the keyboard alone goes through it, back and forth, and Esc ends it for good', async ({
  page,
}) => {
  await visit(page);
  await expectStep(page, PAD, 1, 4);
  await page.keyboard.press('Enter');
  await expectStep(page, SWITCH, 2, 4);
  await tour(page).getByRole('button', { name: 'Voltar', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expectStep(page, PAD, 1, 4);
  await page.keyboard.press('Space');
  await expectStep(page, SWITCH, 2, 4);
  await page.keyboard.press('Enter');
  await expectStep(page, KEYS, 3, 4);
  await page.keyboard.press('Enter');
  await expectStep(page, POWER, 4, 4);
  await page.keyboard.press('Enter');
  await expect(tour(page)).toHaveCount(0);

  await menuButton(page).focus();
  await page.keyboard.press('Enter');
  await entry(page).press('Enter');
  await expectStep(page, PAD, 1, 4);
  await page.keyboard.press('Escape');
  await expect(tour(page)).toHaveCount(0);
  await expect(menuButton(page)).toBeFocused();
  await visit(page);
  await expectNoTour(page);
});

test('with less motion asked, every step shows and nothing moves', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await visit(page);
  for (const [at, step] of EVERYTHING.entries()) {
    await expectStep(page, step, at + 1, EVERYTHING.length);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await press(page, at < EVERYTHING.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);
});

test('on the screen of the PC it waits for the mouse, and asking for it there leads to the mouse', async ({
  page,
}) => {
  await page.goto('/pc/tela');
  await expect(page.locator('app-pc-screen-page.shown')).toBeVisible();
  await expectNoTour(page);
  await menuButton(page).click();
  await entry(page).click();
  await expect(page).toHaveURL(/\/pc\/?$/);
  await expectStep(page, PAD, 1, 4);
});

test('a guest without the screen, on a PC that offers less, sees only what is true there', async ({
  page,
}) => {
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000071',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: ['module:pc'],
  });
  identity.role = 'guest';
  pc.status = { ...pc.status, capabilities: ['pc.screen.v1', 'pc.abs.v1'] };
  await visit(page);
  await expectStep(page, PAD, 1, 1);
  await expect(tour(page).getByRole('button')).toHaveText(['Entendi']);
  await press(page, 'Entendi');
  await expect(tour(page)).toHaveCount(0);
  expect(pc.denied).toEqual([]);
});

test.describe('with the install hint on', () => {
  test.use({ installHintSilenced: false });

  test('the hint goes first, and the tour waits for the next visit', async ({ page }) => {
    const hint = page.getByRole('dialog', { name: 'Atalho na Tela de Início' });
    await visit(page);
    await page.clock.runFor(3500);
    await expect(hint).toBeVisible();
    await expectNoTour(page);
    await page.keyboard.press('Escape');
    await expect(hint).toHaveCount(0);
    await expectNoTour(page);

    await visit(page);
    await expectStep(page, PAD, 1, 4);
  });
});

test.describe('with the tours silenced, as in every other spec', () => {
  test.use({ toursSilenced: true });

  test('no tour opens', async ({ page }) => {
    await visit(page);
    await expectNoTour(page);
  });
});

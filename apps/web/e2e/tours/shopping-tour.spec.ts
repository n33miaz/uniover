import type { Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { ShoppingMock, mockShoppingApi } from '../shopping/shopping-mock';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';

// The API is simulated by routes that do not see what goes through the service worker. Here the tour is on (every other
// spec starts with it already seen).
test.use({ serviceWorkers: 'block', toursSilenced: false, actionTimeout: 20_000 });

const LIST = ['Sua lista', 'Toque em Lista para anotar o que falta em casa.'];
const MARKET = ['Mercado Agora', 'Na loja, marque o que pegou e acompanhe o total.'];
const HISTORY = ['Histórico', 'Cada compra fechada fica guardada aqui.'];
const DETAILS = ['Quem divide a lista', 'Em Detalhes fica quem vê e mexe na lista.'];
const STEPS = [LIST, MARKET, HISTORY, DETAILS];

let identity: IdentityMock;
let shopping: ShoppingMock;

test.beforeEach(async ({ context, page }) => {
  // The clock is the page's own, so "it does not open" is proved by running the time forward, never by waiting.
  await page.clock.install();
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  shopping = await mockShoppingApi(context, identity);
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

const tour = (page: Page) => page.locator('app-tour-card dialog');
const press = (page: Page, name: string) =>
  tour(page).getByRole('button', { name, exact: true }).click();
const entry = (page: Page) =>
  page.locator('app-shopping-hub-page').getByRole('button', { name: 'Ver o Tour', exact: true });

/** The entry of the module with its list open: what every visit waits for before looking for the tour. */
async function visit(page: Page) {
  await page.goto('/compras');
  await expect(page.locator('app-shopping-hub-page .paths')).toBeVisible();
}

/** Time enough for every try of the tour, with none opening it. */
async function expectNoTour(page: Page) {
  await page.clock.runFor(5000);
  await expect(tour(page)).toHaveCount(0);
}

async function expectStep(page: Page, [title, text]: string[], index: number) {
  const heading = tour(page).getByRole('heading', { level: 2 });
  await expect(heading).toHaveText(new RegExp(`${title}\\s*$`));
  await expect(heading).toContainText(`Passo ${index} de ${STEPS.length}`);
  await expect(heading).toBeFocused();
  await expect(tour(page)).toHaveAccessibleDescription(text);
  await expect(tour(page).locator('.ring')).toBeVisible();
  // O esmaecer acabou na tela, e não só no relógio da animação: com a máquina carregada o WebKit dá a animação por
  // terminada com o cartão ainda meio transparente, e o axe mediria o contraste assim.
  await expect(tour(page)).toHaveCSS('opacity', '1');
  await expect(tour(page).locator('.card')).toHaveCSS('opacity', '1');
}

test('the first visit explains the entry, and the next ones never do by themselves', async ({
  page,
}) => {
  await visit(page);
  for (const [at, step] of STEPS.entries()) {
    await expectStep(page, step, at + 1);
    await settle(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await press(page, at < STEPS.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);
  // Reading about a way in never takes it, and writes nothing.
  await expect(page).toHaveURL(/\/compras$/);
  expect(shopping.batches).toEqual([]);

  await visit(page);
  await expectNoTour(page);
  await expect(entry(page)).toBeVisible();
  await expect(entry(page).locator('.ui-dot')).toHaveCount(0);
});

test('a reload in the middle leaves a dot in the entry, and "Ver o Tour" opens it again', async ({
  page,
}) => {
  await visit(page);
  await expectStep(page, LIST, 1);
  await press(page, 'Próximo');
  await expectStep(page, MARKET, 2);

  await visit(page);
  await expectNoTour(page);
  await expect(entry(page).locator('.ui-dot')).toBeVisible();
  await settle(page);
  await expectNoA11yViolations(page);
  await entry(page).click();
  await expectStep(page, LIST, 1);

  await press(page, 'Pular');
  await expect(tour(page)).toHaveCount(0);
  await expect(entry(page).locator('.ui-dot')).toHaveCount(0);
});

test('the keyboard alone goes through it, back and forth, and Esc ends it for good', async ({
  page,
}) => {
  await visit(page);
  await expectStep(page, LIST, 1);
  await page.keyboard.press('Enter');
  await expectStep(page, MARKET, 2);
  await tour(page).getByRole('button', { name: 'Voltar', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expectStep(page, LIST, 1);
  for (const [at, step] of [MARKET, HISTORY, DETAILS].entries()) {
    await page.keyboard.press('Space');
    await expectStep(page, step, at + 2);
  }
  await page.keyboard.press('Enter');
  await expect(tour(page)).toHaveCount(0);

  await entry(page).focus();
  await page.keyboard.press('Enter');
  await expectStep(page, LIST, 1);
  await page.keyboard.press('Escape');
  await expect(tour(page)).toHaveCount(0);
  await expect(entry(page)).toBeFocused();
  await visit(page);
  await expectNoTour(page);
});

test('with less motion asked, every step shows and nothing moves', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await visit(page);
  for (const [at, step] of STEPS.entries()) {
    await expectStep(page, step, at + 1);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await press(page, at < STEPS.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);
});

test('a guest who opens the list directly meets the tour only on the entry', async ({ page }) => {
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000081',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: ['module:shopping'],
  });
  identity.role = 'guest';
  await page.goto('/compras/lista');
  await expect(page.getByRole('textbox', { name: 'Adicionar à lista' })).toBeVisible();
  await expectNoTour(page);
  await page.getByRole('button', { name: 'Voltar às Compras' }).click();
  await expectStep(page, LIST, 1);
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
    await expectStep(page, LIST, 1);
  });
});

test.describe('with the tours silenced, as in every other spec', () => {
  test.use({ toursSilenced: true });

  test('no tour opens', async ({ page }) => {
    await visit(page);
    await expectNoTour(page);
  });
});

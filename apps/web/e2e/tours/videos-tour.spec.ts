import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle } from '../screens/screen-helpers';

// The API is simulated by routes that do not see what goes through the service worker. Here the tour is on (every other
// spec starts with it already seen).
test.use({ serviceWorkers: 'block', toursSilenced: false, actionTimeout: 20_000 });

const ADD = ['Cole um link', 'Cole o link do vídeo e toque em Salvar.'];
const IMPORT = ['Traga do Instagram', 'Importe a sua exportação e os links entram de uma vez.'];
const SHARE = [
  'Salve de outros apps',
  'No Android, compartilhe um link com o UniOver e ele aparece aqui.',
];
const FIND = ['Ache de novo', 'Busque por legenda, autor ou código, ou use os filtros.'];
const OPEN = ['Seu link guardado', 'Abra o vídeo ou copie o link com um toque.'];
const DECIDE = ['Decida o destino', 'Escolha transcrever, manter ou descartar cada link.'];
const EMPTY = [ADD, IMPORT, SHARE];
const FILLED = [ADD, FIND, OPEN, DECIDE];

test.beforeEach(async ({ context, page }) => {
  // The clock is the page's own, so "it does not open" is proved by running the time forward, never by waiting.
  await page.clock.install();
  (await mockIdentityApi(context)).loggedIn = true;
});

const tour = (page: Page) => page.locator('app-tour-card dialog');
const press = (page: Page, name: string) =>
  tour(page).getByRole('button', { name, exact: true }).click();
const entry = (page: Page) =>
  page.locator('app-video-inbox-page').getByRole('button', { name: 'Ver o Tour', exact: true });
const card = (page: Page) => page.locator('.item-card');

/** The box with its links read: what every visit waits for before looking for the tour. */
async function visit(page: Page, links = 0) {
  await page.goto('/videos');
  if (links === 0) await expect(page.locator('.empty-title')).toBeVisible();
  else await expect(card(page)).toHaveCount(links);
}

/** Arrives as a share does, with the notice about the link that was just saved. */
async function shareLink(page: Page) {
  await page.goto('/videos?url=https://youtu.be/video123');
  await page.getByRole('button', { name: 'Salvar link' }).click();
  await expect(card(page)).toHaveCount(1);
}

/** Time enough for every try of the tour, with none opening it. */
async function expectNoTour(page: Page) {
  await page.clock.runFor(5000);
  await expect(tour(page)).toHaveCount(0);
}

async function expectStep(page: Page, [title, text]: string[], index: number, total: number) {
  const heading = tour(page).getByRole('heading', { level: 2 });
  await expect(heading).toHaveText(new RegExp(`${title}\\s*$`));
  await expect(heading).toContainText(`Passo ${index} de ${total}`);
  await expect(heading).toBeFocused();
  await expect(tour(page)).toHaveAccessibleDescription(text);
  await expect(tour(page).locator('.ring')).toBeVisible();
}

/** The ring and the card stay on the screen, and the ring goes all around its control, even one below the edge. */
async function expectOnScreen(page: Page) {
  const screen = page.viewportSize()!;
  for (const part of ['.ring', '.card']) {
    const box = (await tour(page).locator(part).boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(screen.width);
    // At 4 px from the edge the ring has been cut to fit.
    expect(box.y + box.height).toBeLessThan(screen.height - 4);
  }
}

async function goThrough(page: Page, steps: string[][]) {
  for (const [at, step] of steps.entries()) {
    await expectStep(page, step, at + 1, steps.length);
    await settle(page);
    await expectOnScreen(page);
    await expectNoHorizontalScroll(page);
    for (const button of await tour(page).getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(43.5);
    }
    await expectNoA11yViolations(page);
    await press(page, at < steps.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);
}

test('the first visit explains how links get in, and the next ones never do by themselves', async ({
  page,
}) => {
  await visit(page);
  await goThrough(page, EMPTY);
  await visit(page);
  await expectNoTour(page);
  await expect(entry(page)).toBeVisible();
  await expect(entry(page).locator('.ui-dot')).toHaveCount(0);
  const box = (await entry(page).boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(43.5);
});

test('a first visit that brings a link waits for its notice, then explains the links', async ({
  page,
}) => {
  await shareLink(page);
  await expect(tour(page)).toBeVisible();
  // Read once, with no second try: a tour that opened over the notice would find it still here.
  expect(await page.locator('app-video-inbox-page .notice').count()).toBe(0);
  await goThrough(page, FILLED);
});

test('a reload in the middle leaves a dot on the screen, and "Ver o Tour" opens it again', async ({
  page,
}) => {
  await visit(page);
  await expectStep(page, ADD, 1, 3);
  await press(page, 'Próximo');
  await expectStep(page, IMPORT, 2, 3);

  await visit(page);
  await expectNoTour(page);
  await expect(entry(page).locator('.ui-dot')).toBeVisible();
  await settle(page);
  await expectNoA11yViolations(page);
  await entry(page).click();
  await expectStep(page, ADD, 1, 3);

  await press(page, 'Pular');
  await expect(tour(page)).toHaveCount(0);
  await expect(entry(page).locator('.ui-dot')).toHaveCount(0);
});

test('the keyboard alone goes through it, and no key reaches the links behind it', async ({
  page,
}) => {
  await shareLink(page);
  await expectStep(page, ADD, 1, 4);
  for (const key of ['l', 't', 'v', 'j']) await page.keyboard.press(key);
  await expectStep(page, ADD, 1, 4);
  await page.keyboard.press('Enter');
  await expectStep(page, FIND, 2, 4);
  await tour(page).getByRole('button', { name: 'Voltar', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expectStep(page, ADD, 1, 4);
  for (const [at, step] of [FIND, OPEN, DECIDE].entries()) {
    await page.keyboard.press('Space');
    await expectStep(page, step, at + 2, 4);
  }
  await page.keyboard.press('Enter');
  await expect(tour(page)).toHaveCount(0);
  await expect(card(page)).toHaveCount(1);
  await expect(card(page).locator('select')).toHaveValue('pending');
  await expect(card(page).locator('.btn-action[aria-pressed="true"]')).toHaveCount(0);

  await entry(page).focus();
  await page.keyboard.press('Enter');
  await expectStep(page, ADD, 1, 4);
  await page.keyboard.press('Escape');
  await expect(tour(page)).toHaveCount(0);
  await expect(entry(page)).toBeFocused();
  await visit(page, 1);
  await expectNoTour(page);
});

test('with less motion asked, every step shows and nothing moves', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await visit(page);
  for (const [at, step] of EMPTY.entries()) {
    await expectStep(page, step, at + 1, EMPTY.length);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await press(page, at < EMPTY.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);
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
    await expectStep(page, ADD, 1, 3);
  });
});

test.describe('with the tours silenced, as in every other spec', () => {
  test.use({ toursSilenced: true });

  test('no tour opens', async ({ page }) => {
    await visit(page);
    await expectNoTour(page);
  });
});

import { BrowserContext, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { SEED_ROUTINE_IDS } from '../training/support/training-seed';
import { openTraining, startTraining } from '../training/support/training-pages';

// The API is simulated by routes that do not see what goes through the service worker. Here the tour is on (every other
// spec starts with it already seen).
test.use({
  serviceWorkers: 'block',
  toursSilenced: false,
  timezoneId: 'America/Sao_Paulo',
  actionTimeout: 20_000,
});

const WEEK = ['Sua semana', 'Cada dia mostra o treino marcado. Toque em um dia para ver.'];
const TODAY = ['O treino de hoje', 'Os exercícios do dia, na ordem.'];
const START = ['Começar', 'Toque para iniciar e marcar cada série.'];
const TABS = ['Exercícios e progresso', 'Veja como fazer cada exercício e como você evolui.'];
const EMPTY = ['Monte sua rotina', 'Escolha os dias e os treinos. Leva um minuto.'];
const STEPS = [WEEK, TODAY, START, TABS];

/** The last Monday already past, at noon: the simulated server refuses a clock more than a day ahead. */
function monday(): Date {
  const day = new Date();
  do day.setUTCDate(day.getUTCDate() - 1);
  while (day.getUTCDay() !== 1);
  return new Date(`${day.toISOString().slice(0, 10)}T12:00:00-03:00`);
}

test.beforeEach(async ({ page }) => {
  // The clock is the page's own, so "it does not open" is proved by running the time forward, never by waiting.
  await page.clock.install({ time: monday() });
});

/** A program with a workout on Monday and another on Tuesday: the home where the four steps are true. */
async function withProgram(context: BrowserContext, page: Page) {
  const server = await startTraining(context, page);
  const days: Record<string, number[]> = { [SEED_ROUTINE_IDS.a]: [1], [SEED_ROUTINE_IDS.b]: [2] };
  server.seed(
    'routines',
    server
      .rows('routines')
      .map((row) => ({ ...row, programId: 'semana', weekdays: days[String(row['id'])] })),
  );
  const at = '2026-10-02T10:00:00.0000000+00:00';
  server.seed('program', [{ id: 'active', programId: 'semana', clientUpdatedAt: at }]);
  return server;
}

const tour = (page: Page) => page.locator('app-tour-card dialog');
const press = (page: Page, name: string) =>
  tour(page).getByRole('button', { name, exact: true }).click();
const menuButton = (page: Page) =>
  page.locator('app-page-top-bar').getByRole('button', { name: 'Mais opções' });
const entry = (page: Page) =>
  page.getByRole('dialog', { name: 'Opções' }).getByRole('button', { name: 'Ver o Tour' });

/** The training home with its card settled: what every visit waits for before looking for the tour. */
async function visit(page: Page, card: 'routine' | 'empty' = 'routine') {
  await openTraining(page, '/treino');
  await expect(page.locator(`app-today-home[data-day="${card}"]`)).toBeVisible({ timeout: 25_000 });
  await expect(menuButton(page)).toBeAttached();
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

test('the first visit explains the home, and the next ones never do by themselves', async ({
  page,
  context,
}) => {
  await withProgram(context, page);
  await visit(page);
  for (const [at, step] of STEPS.entries()) {
    await expectStep(page, step, at + 1, STEPS.length);
    await settle(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await press(page, at < STEPS.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);

  await visit(page);
  await expectNoTour(page);
  await menuButton(page).click();
  await expect(entry(page)).toBeVisible();
  await expect(entry(page).locator('.ui-dot')).toHaveCount(0);
});

test('a reload in the middle leaves a dot in the menu, and "Ver o Tour" opens it again', async ({
  page,
  context,
}) => {
  await withProgram(context, page);
  await visit(page);
  await expectStep(page, WEEK, 1, 4);
  await press(page, 'Próximo');
  await expectStep(page, TODAY, 2, 4);

  await visit(page);
  await expectNoTour(page);
  await menuButton(page).click();
  await expect(entry(page).locator('.ui-dot')).toBeVisible();
  await settle(page);
  await expectNoA11yViolations(page);
  await entry(page).click();
  await expectStep(page, WEEK, 1, 4);
  expect(await page.locator('dialog[open]').count()).toBe(1);

  await press(page, 'Pular');
  await expect(tour(page)).toHaveCount(0);
  await expect(menuButton(page)).toBeFocused();
  await menuButton(page).click();
  await expect(entry(page)).toBeVisible();
  await expect(entry(page).locator('.ui-dot')).toHaveCount(0);
});

test('the keyboard alone goes through it, back and forth, and Esc ends it for good', async ({
  page,
  context,
}) => {
  await withProgram(context, page);
  await visit(page);
  await expectStep(page, WEEK, 1, 4);
  await page.keyboard.press('Enter');
  await expectStep(page, TODAY, 2, 4);
  await tour(page).getByRole('button', { name: 'Voltar', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expectStep(page, WEEK, 1, 4);
  for (const [at, step] of [TODAY, START, TABS].entries()) {
    await page.keyboard.press('Space');
    await expectStep(page, step, at + 2, 4);
  }
  await page.keyboard.press('Enter');
  await expect(tour(page)).toHaveCount(0);

  await menuButton(page).focus();
  await page.keyboard.press('Enter');
  await entry(page).press('Enter');
  await expectStep(page, WEEK, 1, 4);
  await page.keyboard.press('Escape');
  await expect(tour(page)).toHaveCount(0);
  await expect(menuButton(page)).toBeFocused();
  await visit(page);
  await expectNoTour(page);
});

test('with less motion asked, every step shows and nothing moves', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await withProgram(context, page);
  await visit(page);
  for (const [at, step] of STEPS.entries()) {
    await expectStep(page, step, at + 1, STEPS.length);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await press(page, at < STEPS.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);
});

test('without a routine it is a single step, about building one', async ({ page, context }) => {
  await startTraining(context, page, { routines: false });
  await visit(page, 'empty');
  await expectStep(page, EMPTY, 1, 1);
  await expect(tour(page).getByRole('button')).toHaveText(['Entendi']);
  await settle(page);
  await expectNoA11yViolations(page);
  await press(page, 'Entendi');
  await expect(tour(page)).toHaveCount(0);
  await visit(page, 'empty');
  await expectNoTour(page);
});

test('the workout keeps its own note about what is new, with no tour over it', async ({
  page,
  context,
}) => {
  await withProgram(context, page);
  await visit(page);
  await expectStep(page, WEEK, 1, 4);
  await press(page, 'Pular');
  await page.getByRole('button', { name: 'Iniciar Treino' }).click();
  const note = page.getByRole('complementary', { name: 'Novidades no treino' });
  await expect(note).toBeVisible();
  await expectNoTour(page);
  await note.getByRole('button', { name: 'Fechar' }).click();
  await expect(note).toHaveCount(0);
});

test.describe('with the install hint on', () => {
  test.use({ installHintSilenced: false });

  test('the hint goes first, and the tour waits for the next visit', async ({ page, context }) => {
    const hint = page.getByRole('dialog', { name: 'Atalho na Tela de Início' });
    await withProgram(context, page);
    await visit(page);
    await page.clock.runFor(3500);
    await expect(hint).toBeVisible();
    await expectNoTour(page);
    await page.keyboard.press('Escape');
    await expect(hint).toHaveCount(0);
    await expectNoTour(page);

    await visit(page);
    await expectStep(page, WEEK, 1, 4);
  });
});

test.describe('with the tours silenced, as in every other spec', () => {
  test.use({ toursSilenced: true });

  test('no tour opens', async ({ page, context }) => {
    await withProgram(context, page);
    await visit(page);
    await expectNoTour(page);
  });
});

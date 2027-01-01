import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { startFamily } from './family-checks';
import { DAUGHTER, type FamilyMock } from './family-mock';
import { NOON, fillFamily, motionSeen, recordMotion } from './look-checks';
import { type UseMock, mockUse } from './use-mock';

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const PERSON = `/familia/pessoa/${DAUGHTER}`;
let family: FamilyMock;
let use: UseMock;

test.beforeEach(async ({ context, page }) => {
  family = await startFamily(context, page);
  await page.clock.setFixedTime(NOON);
  fillFamily(family);
  use = await mockUse(context, NOON);
  Object.assign(use, { usage: 'ok', activity: 'ok' });
});

const time = (page: Page) => page.getByRole('region', { name: 'Tempo de Uso' });
const activity = (page: Page) => page.getByRole('region', { name: 'Atividades' });
const lines = (page: Page) => activity(page).getByRole('listitem');
const more = (page: Page) => activity(page).getByRole('button', { name: 'Ver Mais' });

test('the head sees the time and the last three activities', async ({ page }) => {
  await page.goto(PERSON);
  await expect(time(page).locator('.total')).toHaveText('1 h 45 min');
  await expect(time(page).getByRole('listitem')).toHaveText([/TV\s*1 h 15 min/, /PC\s*30 min/]);
  await expect(lines(page)).toHaveText([
    /Controle da TV usado\s*Hoje, 12h/,
    /PC bloqueado: Mesa\s*Hoje, 7h/,
    /App aberto na TV\s*Hoje, 2h/,
  ]);
  await expect(activity(page)).toContainText('Aqui só aparece o que foi feito nas suas coisas.');
});

test('an invite and the change for everybody have neither', async ({ page }) => {
  for (const path of ['/familia/convidar', '/familia/mudar']) {
    await page.goto(path);
    await expect(page.getByRole('switch', { name: 'Ar da Sala' })).toBeVisible();
    await expect(time(page)).toHaveCount(0);
    await expect(activity(page)).toHaveCount(0);
  }
  expect(use.asked).toEqual([]);
});

test('see more adds a page below and moves the focus; the last page has no see more', async ({
  page,
}) => {
  await page.goto(PERSON);
  await more(page).focus();
  await page.keyboard.press('Enter');
  await expect(lines(page)).toHaveCount(13);
  await expect(lines(page).nth(3)).toBeFocused();
  await more(page).click();
  await expect(lines(page)).toHaveCount(15);
  await expect(lines(page).nth(13)).toBeFocused();
  await expect(more(page)).toHaveCount(0);
});

test('tapped twice fast asks once', async ({ page }) => {
  await page.goto(PERSON);
  await more(page).dblclick();
  await expect(lines(page)).toHaveCount(13);
  expect(use.asked).toEqual(['limit=3', 'limit=10&cursor=3']);
});

test('a server without the routes shows nothing of it', async ({ page }) => {
  Object.assign(use, { usage: 'missing', activity: 'missing' });
  await page.goto(PERSON);
  await expect(page.getByRole('radio', { name: 'Convidado' })).toBeVisible();
  await expect(time(page)).toHaveCount(0);
  await expect(activity(page)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  // What is under them takes their place, with the same distance as the other groups.
  await settle(page);
  const gap = await page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    return box('app-family-person-page section').top - box('app-family-person-page .who').bottom;
  });
  expect(gap).toBeCloseTo(24, 0);
});

test('a failure of one block leaves the other and the page working', async ({ page }) => {
  use.usage = 'broken';
  await page.goto(PERSON);
  await expect(time(page).getByRole('alert')).toHaveText('Não deu para ver o tempo de uso.');
  await expect(lines(page)).toHaveCount(3);
  await page.getByRole('button', { name: 'Pausar' }).click();
  await expect(page.getByRole('button', { name: 'Retomar' })).toBeVisible();
  expect(family.writes.map(({ route }) => route)).toEqual([`POST /members/${DAUGHTER}/pause`]);
  use.usage = 'ok';
  await time(page).getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect(time(page).locator('.total')).toHaveText('1 h 45 min');
});

test('a day shows its value by touch and by keyboard', async ({ page }) => {
  await page.goto(PERSON);
  const shown = time(page).locator('.shown');
  await expect(shown).toHaveText(/Hoje\s*1 h 45 min/);
  await time(page).getByRole('radio', { name: 'Domingo, 18/10: 2 h 55 min' }).click();
  await expect(shown).toHaveText(/Domingo, 18\/10\s*2 h 55 min/);
  await page.keyboard.press('ArrowLeft');
  await expect(shown).toHaveText(/Sábado, 17\/10\s*0 min/);
  await expect(time(page).getByRole('radio', { name: /Sábado/ })).toBeFocused();
});

test('the page does not wait for the two blocks, and nothing moves when the numbers arrive', async ({
  page,
}) => {
  let release = () => {};
  use.held = new Promise<void>((resolve) => (release = resolve));
  await page.goto(PERSON);
  await expect(page.getByRole('switch', { name: 'Ar da Sala' })).toBeEnabled();
  await expect(page.locator('app-usage-week-shape')).toBeVisible();
  await expect(page.locator('app-family-activity-shape')).toBeVisible();
  await settle(page);
  const places = () =>
    page.evaluate(() =>
      [
        ...document.querySelectorAll(
          'app-family-person-page :is(h2, .days, .bar, .module, app-family-activity .ui-row, .last)',
        ),
      ].map((part) => Math.round(part.getBoundingClientRect().top + scrollY)),
    );
  const before = await places();
  release();
  await expect(time(page).locator('.total')).toHaveText('1 h 45 min');
  await expect(lines(page)).toHaveCount(3);
  await settle(page);
  const after = await places();
  expect(after).toHaveLength(before.length);
  for (const [at, place] of after.entries()) {
    expect(Math.abs(place - before[at]), `part ${at}`).toBeLessThanOrEqual(1);
  }
});

test('reduced motion: no animation runs', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  let release = () => {};
  use.held = new Promise<void>((resolve) => (release = resolve));
  await page.goto(PERSON);
  await expect(page.locator('app-usage-week-shape')).toBeVisible();
  await recordMotion(page);
  release();
  await expect(time(page).locator('.total')).toBeVisible();
  await time(page)
    .getByRole('radio', { name: /Domingo/ })
    .click();
  await more(page).click();
  await expect(lines(page)).toHaveCount(13);
  const still = ['filter', 'ui-pulse', 'ui-wait-in'];
  expect((await motionSeen(page)).filter((name) => !still.includes(name))).toEqual([]);
});

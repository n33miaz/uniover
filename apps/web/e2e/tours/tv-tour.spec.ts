import { BrowserContext, Page } from '@playwright/test';
import { GUEST, IdentityMock, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import {
  MockTv,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from '../tv/tv-mock';

// The API is simulated by routes that do not see what goes through the service worker. Here the tour is on (every other
// spec starts with it already seen).
test.use({ serviceWorkers: 'block', toursSilenced: false, actionTimeout: 20_000 });

const GUEST_ID = '00000000-0000-4000-8000-000000000061';
const LIVING: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Sala',
  isDefault: true,
  agentSlug: 'pc-sala',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
};
const BEDROOM: MockTv = {
  ...LIVING,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Quarto',
  isDefault: false,
  agentSlug: 'pc-quarto',
};

const NAME = ['Sua TV', 'Toque no nome para trocar de TV.'];
const PAGES = ['Três jeitos de controlar', 'Deslize para o lado: setas, números ou toque.'];
const KEYS = ['Sempre à mão', 'Volume, canal e teclado ficam aqui embaixo.'];
const SHORTCUTS = ['Seus atalhos', 'Abra um app da TV com um toque.'];

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  // The clock is the page's own, so "it does not open" is proved by running the time forward, never by waiting.
  await page.clock.install();
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

/** Two TVs and the three pages of the stage: the screen where the four steps are true. */
async function everything(context: BrowserContext) {
  tv.tvs = [{ ...LIVING }, { ...BEDROOM }];
  await context.addInitScript((account) => {
    localStorage.setItem(
      `uniover.tv.prefs.v2.${account}`,
      JSON.stringify({ showNumbers: true, showTouchpad: true }),
    );
  }, OWNER_ID);
}

function signInAsGuest(permissions: string[]) {
  identity.guests.push({
    id: GUEST_ID,
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions,
  });
  identity.role = 'guest';
}

const tour = (page: Page) => page.locator('app-tour-card dialog');
const press = (page: Page, name: string) =>
  tour(page).getByRole('button', { name, exact: true }).click();
const menuButton = (page: Page) => page.getByRole('button', { name: 'Mais opções' });
const help = (page: Page) => page.getByRole('dialog', { name: 'Ajuda' });
const entry = (page: Page) => help(page).getByRole('button', { name: 'Ver o Tour' });

/** The TV screen, live: what every visit waits for before looking for the tour. */
async function visit(page: Page) {
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('.tv[data-screen-ready="tv"]')).toBeVisible();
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

/** The arrow beside the name is part of what the first step points at: the ring goes around it, never across it. */
async function expectArrowInsideRing(page: Page) {
  const arrow = (await page.locator('button.title.switcher .chevron').boundingBox())!;
  const ring = (await tour(page).locator('.ring').boundingBox())!;
  expect(arrow.x + arrow.width).toBeLessThan(ring.x + ring.width);
}

async function openHelp(page: Page) {
  await menuButton(page).click();
  await page
    .getByRole('dialog', { name: 'Mais opções' })
    .getByRole('button', { name: 'Ajuda', exact: true })
    .click();
  await expect(entry(page)).toBeVisible();
}

test('the first visit explains the control, and the next ones never do by themselves', async ({
  page,
  context,
}) => {
  await everything(context);
  await visit(page);
  const steps = [NAME, PAGES, KEYS, SHORTCUTS];
  for (const [at, step] of steps.entries()) {
    await expectStep(page, step, at + 1, steps.length);
    await settle(page);
    if (step === NAME) await expectArrowInsideRing(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await press(page, at < steps.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);

  await visit(page);
  await expectNoTour(page);
  await openHelp(page);
  await expect(entry(page).locator('.ui-dot')).toHaveCount(0);
});

test('a reload in the middle leaves a dot in the help, and "Ver o Tour" opens it again', async ({
  page,
}) => {
  await visit(page);
  await expectStep(page, KEYS, 1, 2);
  await press(page, 'Próximo');
  await expectStep(page, SHORTCUTS, 2, 2);

  await visit(page);
  await expectNoTour(page);
  await openHelp(page);
  await expect(entry(page).locator('.ui-dot')).toBeVisible();
  await entry(page).click();
  await expectStep(page, KEYS, 1, 2);
  expect(await page.locator('dialog[open]').count()).toBe(1);

  await press(page, 'Pular');
  await expect(tour(page)).toHaveCount(0);
  await expect(menuButton(page)).toBeFocused();
  await openHelp(page);
  await expect(entry(page).locator('.ui-dot')).toHaveCount(0);
});

test('the keyboard alone goes through it, back and forth, and Esc ends it for good', async ({
  page,
}) => {
  await visit(page);
  await expectStep(page, KEYS, 1, 2);
  await page.keyboard.press('Enter');
  await expectStep(page, SHORTCUTS, 2, 2);
  await tour(page).getByRole('button', { name: 'Voltar', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expectStep(page, KEYS, 1, 2);
  await page.keyboard.press('Space');
  await expectStep(page, SHORTCUTS, 2, 2);
  await page.keyboard.press('Enter');
  await expect(tour(page)).toHaveCount(0);

  await menuButton(page).focus();
  await page.keyboard.press('Enter');
  await page
    .getByRole('dialog', { name: 'Mais opções' })
    .getByRole('button', { name: 'Ajuda', exact: true })
    .press('Enter');
  await entry(page).press('Enter');
  await expectStep(page, KEYS, 1, 2);
  await page.keyboard.press('Escape');
  await expect(tour(page)).toHaveCount(0);
  await expect(menuButton(page)).toBeFocused();
  await visit(page);
  await expectNoTour(page);
});

test('with less motion asked, every step shows and nothing moves', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await everything(context);
  await visit(page);
  const steps = [NAME, PAGES, KEYS, SHORTCUTS];
  for (const [at, step] of steps.entries()) {
    await expectStep(page, step, at + 1, steps.length);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await press(page, at < steps.length - 1 ? 'Próximo' : 'Entendi');
  }
  await expect(tour(page)).toHaveCount(0);
});

test('an account with one guide in the help opens the tour from there too', async ({ page }) => {
  signInAsGuest(['module:tv', 'tv:control']);
  await visit(page);
  await expectStep(page, KEYS, 1, 1);
  await press(page, 'Entendi');
  await openHelp(page);
  await expect(help(page).getByRole('link')).toHaveCount(1);
  await entry(page).click();
  await expectStep(page, KEYS, 1, 1);
  expect(tv.denied).toEqual([]);
});

test('the TV permission goes first, and the tour waits for the next visit', async ({ page }) => {
  signInAsGuest(['module:tv', 'tv:control']);
  const asking = {
    ...BEDROOM,
    capabilities: ['tv.remote', 'tv.kind.android', 'tv.permission.v1'],
    permissionNeeded: true,
  };
  tv.tvs = [{ ...LIVING }, asking];
  tv.members[asking.id] = [GUEST_ID];
  await page.goto('/tv');
  await expect(page.locator('app-tv-permission-sheet dialog')).toBeVisible();
  await expectNoTour(page);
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
    await expectStep(page, KEYS, 1, 2);
  });
});

test.describe('with the tours silenced, as in every other spec', () => {
  test.use({ toursSilenced: true });

  for (const account of ['owner', 'guest']) {
    test(`no tour opens for the ${account}`, async ({ page }) => {
      if (account === 'guest') signInAsGuest(['module:tv', 'tv:control', 'tv:launch']);
      await visit(page);
      await expectNoTour(page);
    });
  }
});

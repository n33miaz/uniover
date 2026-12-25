import { BrowserContext, Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { PcMock, mockPcApi } from '../pc/pc-mock';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { startTraining } from '../training/support/training-pages';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from '../tv/tv-mock';

// The API is simulated by routes that do not see what goes through the service worker. Every tour starts already seen here
// (the default of the specs): what opens is only what a row asked for.
test.use({ serviceWorkers: 'block', actionTimeout: 20_000 });

/** The address only changes once the files of the area have arrived. */
const ARRIVAL = { timeout: 25_000 };

let identity: IdentityMock;
let tv: TvMock;
let pc: PcMock;

async function signedIn(context: BrowserContext, page: Page) {
  // The clock is the page's own, so "it does not open" is proved by running the time forward, never by waiting.
  await page.clock.install();
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  pc = await mockPcApi(context, identity);
  await installFakeEventSource(page);
}

function signInAsGuest(permissions: string[]) {
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000081',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions,
  });
  identity.role = 'guest';
}

const rows = (page: Page) => page.locator('app-tours-page a');
const row = (page: Page, name: string) => page.getByRole('link', { name, exact: true });
const tour = (page: Page) => page.locator('app-tour-card dialog');
const heading = (page: Page) => tour(page).getByRole('heading', { level: 2 });

/** The TV screen, live: its tour waits for the state of the TV. */
async function tvReady(page: Page) {
  await expect(page).toHaveURL(/\/tv\/?$/, ARRIVAL);
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('.tv[data-screen-ready="tv"]')).toBeVisible();
}

test('Ajustes leads to the list of tours, and the arrow leads back', async ({ context, page }) => {
  await signedIn(context, page);
  await page.goto('/ajustes');
  await page.getByRole('link', { name: /^Tours/ }).click();
  await expect(page).toHaveURL(/\/ajustes\/tours$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Tours' })).toBeFocused();
  await expect(rows(page)).toHaveText(['Controle da TV', 'Controle do PC', 'Treino']);
  await expect(page.getByText('Menos de 20 segundos cada.')).toBeVisible();
  await settle(page);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
  await page.getByRole('button', { name: 'Voltar às Configurações' }).click();
  await expect(page).toHaveURL(/\/ajustes$/);
});

test('a row opens a tour already seen, once: a reload does not repeat it', async ({
  context,
  page,
}) => {
  await signedIn(context, page);
  await page.goto('/ajustes/tours');
  await row(page, 'Controle da TV').click();
  await tvReady(page);
  await expect(heading(page)).toContainText('Sempre à mão');
  await expect(heading(page)).toBeFocused();
  await tour(page).getByRole('button', { name: 'Pular', exact: true }).click();
  await expect(tour(page)).toHaveCount(0);

  await page.reload();
  await tvReady(page);
  await page.clock.runFor(5000);
  await expect(tour(page)).toHaveCount(0);
});

test('the keyboard alone opens the tour of the PC, and Esc ends it', async ({ context, page }) => {
  await signedIn(context, page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/ajustes/tours');
  await row(page, 'Controle do PC').focus();
  expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/pc\/?$/, ARRIVAL);
  await expect(heading(page)).toContainText('A tela é o mouse');
  await page.keyboard.press('Escape');
  await expect(tour(page)).toHaveCount(0);
});

test('the row of the training opens its tour', async ({ context, page }) => {
  await startTraining(context, page, { routines: false });
  await page.goto('/ajustes/tours');
  await row(page, 'Treino').click();
  await expect(page).toHaveURL(/\/treino\/?$/, ARRIVAL);
  await expect(heading(page)).toBeVisible({ timeout: 25_000 });
});

test('a guest sees only the tours of the areas they may open', async ({ context, page }) => {
  await signedIn(context, page);
  signInAsGuest(['module:tv', 'tv:control']);
  await page.goto('/ajustes/tours');
  await expect(rows(page)).toHaveText(['Controle da TV']);
  expect(pc.requests).toEqual([]);
});

test('without a computer, the tour of the PC is not offered', async ({ context, page }) => {
  await signedIn(context, page);
  pc.status = { ...pc.status, available: false, online: false };
  await page.goto('/ajustes/tours');
  await expect.poll(() => pc.requests.length).toBeGreaterThan(0);
  await expect(rows(page)).toHaveText(['Controle da TV', 'Treino']);
});

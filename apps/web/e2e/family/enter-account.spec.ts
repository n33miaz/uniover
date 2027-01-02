import type { Page } from '@playwright/test';
import { acceptInvite } from '../auth/accept-invite';
import { GUEST, type IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { FAMILY_LINK, mockFamilyInvite } from './enter-mock';
import { expectSound } from './family-checks';

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;

test.beforeEach(async ({ context }) => {
  identity = await mockIdentityApi(context);
  await mockFamilyInvite(context, identity);
});

const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const link = () => `/convite#${identity.seedInvite().token}`;

/** Nothing of the card is cut at the side. */
async function expectWhole(page: Page) {
  const cut = await page.locator('app-auth-layout .card').evaluate((card) =>
    [...card.querySelectorAll<HTMLElement>('h1, h2, p, a, label, button')]
      .filter((el) => el.checkVisibility() && !el.matches('.ui-visually-hidden, .toggle'))
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => el.textContent?.trim()),
  );
  expect(cut).toEqual([]);
}

test('who is signed in is told so, and the account stays until the new one is created', async ({
  page,
}) => {
  identity.loggedIn = true;
  const invite = link();
  await page.goto(invite);
  await expect(title(page, 'Você Já Entrou')).toBeFocused();
  await expect(page.locator('.account')).toContainText(OWNER.email);
  await expect(page.getByLabel('E-mail')).toHaveCount(0);

  await page.getByRole('link', { name: 'Voltar ao App' }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(identity.requests.filter(({ url }) => url.includes('guest-invites/accept'))).toEqual([]);

  await page.goto(invite);
  await page.getByRole('button', { name: 'Criar Conta Nova' }).press('Enter');
  await expect(title(page, 'Criar Conta')).toBeFocused();
  await expect(page.getByLabel('E-mail')).toBeVisible();
});

test('who is not signed in goes straight to the form', async ({ page }) => {
  await acceptInvite(page, identity.seedInvite().token);
  await expect(page).toHaveURL(/\/$/);
});

/** Who opens the link is signed in with a guest account. */
function signIn() {
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000081',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: [],
  });
  identity.role = 'guest';
  identity.loggedIn = true;
}

const STATES = [
  { state: 'account', address: link, name: 'Criar Conta' },
  { state: 'account-open', address: link, name: 'Criar Conta', details: true },
  { state: 'family-new', address: () => FAMILY_LINK, name: 'Convite de Família' },
  { state: 'signed-in', address: link, name: 'Você Já Entrou', signedIn: true },
  { state: 'family-ask', address: () => FAMILY_LINK, name: 'Família da Avó', signedIn: true },
];

// One test for each state: the checks of a state, in both themes, take a browser that paints slowly several seconds.
for (const width of [320, 360, 412, 1280]) {
  for (const { state, address, name, details, signedIn } of STATES) {
    test(`every state fits in ${width} px, in both themes: ${state}`, async ({ page }, info) => {
      await page.setViewportSize({ width, height: 800 });
      await page.emulateMedia({ reducedMotion: 'reduce' });
      if (signedIn) signIn();
      await page.goto(address());
      await expect(title(page, name)).toBeVisible();
      if (details) {
        await page.locator('summary').press('Enter');
        await expect(page.getByText('Quem administra vê o seu uso')).toBeVisible();
        await title(page, name).focus();
      }
      await expect(page.locator('h1')).toBeFocused();
      await expectSound(page);
      await expectWhole(page);
      await screenshot(page, info.outputPath(`${state}-${width}.png`), { fullPage: true });
    });
  }
}

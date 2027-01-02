import type { Page } from '@playwright/test';
import { GUEST, type IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { MAC, useDevice } from '../install/device';
import { type EnterMock, FAMILY_LINK, FAMILY_SECRET, mockFamilyInvite } from './enter-mock';
import { expectSound } from './family-checks';

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let invite: EnterMock;

test.beforeEach(async ({ context, page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  // A device with nothing to install: a new account goes straight on.
  await useDevice(page, MAC);
  identity = await mockIdentityApi(context);
  invite = await mockFamilyInvite(context, identity);
});

/** The texts that do not fit: cut at the side, or in more than one line. The notes about the record and about who sees what have more. */
const badTexts = (page: Page) =>
  page.locator('app-auth-layout .card').evaluate((card) =>
    [...card.querySelectorAll<HTMLElement>('h1, h2, p, a, label, button')]
      .filter(
        (el) =>
          el.checkVisibility() &&
          !el.matches('.ui-visually-hidden, .toggle, .audit, .account, app-family-enter-who p'),
      )
      .filter((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const tops = [...range.getClientRects()].map((rect) => Math.round(rect.bottom));
        return el.scrollWidth > el.clientWidth + 1 || Math.max(...tops) - Math.min(...tops) > 8;
      })
      .map((el) => el.textContent?.trim()),
  );

/** The screen fits in 360 px, in both themes, and so does every sentence of the card. */
async function expectFits(page: Page) {
  await expectSound(page);
  expect(await badTexts(page)).toEqual([]);
}

/** The secret is only in the bodies of the requests: not in an address, in the storage or in the history. */
async function expectSecretUnseen(page: Page) {
  const kept = await page.evaluate(() =>
    JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state, location.href]),
  );
  expect(kept).not.toContain(FAMILY_SECRET);
  expect(identity.requests.filter(({ url }) => url.includes(FAMILY_SECRET))).toEqual([]);
}

test('who has an account signs in, comes back to the invite and enters with one touch', async ({
  page,
}) => {
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000081',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: [],
  });
  invite.modules = ['module:shopping'];
  const sunday = new Date();
  sunday.setDate(sunday.getDate() + 3);
  sunday.setHours(0, 0, 0, 0);
  invite.until = sunday.toISOString();
  await page.goto(FAMILY_LINK);
  await expect(page).toHaveURL(/\/convite\?m=familia$/);
  await page.getByRole('link', { name: 'Já tem conta? Entre nela.' }).click();
  await expect(page).toHaveURL(/\/entrar\?next=%2Fconvite%3Fm%3Dfamilia$/);
  await expectSecretUnseen(page);

  await page.getByLabel('E-mail').fill(GUEST.email);
  await page.getByLabel('Senha', { exact: true }).fill(GUEST.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Família da Avó' })).toBeVisible();
  await expect(page.getByText('Compras', { exact: true })).toBeVisible();
  await expect(page.getByText(/^Até .+, 23h59$/)).toBeVisible();
  expect(invite.calls.map(({ path }) => path)).toEqual(['preview']);
  await expectSecretUnseen(page);
  await expectFits(page);

  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/compras$/);
  expect(invite.calls.filter(({ path }) => path === 'accept')).toEqual([
    { path: 'accept', body: { token: FAMILY_SECRET } },
  ]);
});

test('who has no account creates one on the same page and enters', async ({ page }) => {
  await page.goto(FAMILY_LINK);
  await expect(page.getByRole('heading', { level: 1, name: 'Convite de Família' })).toBeVisible();
  await expectFits(page);

  await page.getByLabel('Seu nome').fill('Bia');
  await page.getByLabel('E-mail').fill('bia@exemplo.com');
  await page.getByLabel('Senha', { exact: true }).fill('Uma-senha-bem-longa-9!');
  await expectFits(page);
  invite.refusal = 'household-full';
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('A família já está completa.');
  await expectFits(page);

  invite.refusal = null;
  await page.getByRole('button', { name: 'Tentar de Novo' }).click();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  expect(invite.calls.at(-1)).toEqual({
    path: 'accept-new',
    body: {
      token: FAMILY_SECRET,
      name: 'Bia',
      email: 'bia@exemplo.com',
      password: 'Uma-senha-bem-longa-9!',
    },
  });
  await expectSecretUnseen(page);

  // The link works once.
  await page.goto(FAMILY_LINK);
  await expect(page.getByRole('alert')).toContainText('Este link não vale mais.');
  await expectFits(page);
});

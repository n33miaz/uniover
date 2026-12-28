import type { Page } from '@playwright/test';
import { GUEST, type IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import {
  DAUGHTER,
  type FamilyMock,
  HOLDER,
  VISIT,
  everyTv,
  mockFamilyApi,
  oneTv,
  person,
  theAir,
  theList,
} from './family-mock';

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let family: FamilyMock;

test.beforeEach(async ({ context, page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  identity = await mockIdentityApi(context);
  family = await mockFamilyApi(context, identity);
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000081',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: ['module:tv'],
  });
  identity.role = 'guest';
  identity.loggedIn = true;
});

/** The texts that do not fit: cut at the side, or in more than one line. The names of the tests are short on purpose. */
const badTexts = (page: Page) =>
  page.evaluate(() => {
    const short =
      '.ui-row-title, .ui-row-sub, .ui-section-label, .ui-btn, .ui-chip, .end span, .kinds span, h1';
    return [...document.querySelectorAll<HTMLElement>(short)]
      .filter((el) => el.checkVisibility() && !el.closest('dialog, app-install-hint'))
      .filter((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        const tops = [...range.getClientRects()].map((rect) => Math.round(rect.bottom));
        return el.scrollWidth > el.clientWidth + 1 || Math.max(...tops) - Math.min(...tops) > 6;
      })
      .map((el) => el.textContent?.trim());
  });

/** The screen fits in 360 px, in the light and in the dark theme. */
async function expectSound(page: Page) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await settle(page);
    expect(await badTexts(page)).toEqual([]);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
  }
}

test('who invites reaches a link in two touches, with one password', async ({ page }) => {
  await page.goto('/familia');
  await page.getByRole('link', { name: 'Convidar', exact: true }).click();
  await expect(page.getByRole('switch', { name: 'Todas as TVs' })).toBeChecked();
  await expect(page.getByRole('switch', { name: 'Todos os PCs' })).not.toBeChecked();
  await expectSound(page);

  await page.getByRole('button', { name: 'Criar Link' }).click();
  const password = page.getByLabel('Senha', { exact: true });
  await expect(password).toBeFocused();
  await password.fill(GUEST.password);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('img', { name: 'QR do convite para a família' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  expect(family.writes.map(({ route }) => route)).toEqual([
    'POST ',
    'PUT /shares',
    'POST /invites',
  ]);
  expect(family.writes[2].body).toEqual({ kind: 'family', length: 'forever', shares: [] });
  expect(family.passwords.map(({ action }) => action)).toEqual([
    'identity.household-manage',
    'identity.household-invite',
  ]);
  const stored = await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }));
  expect(page.url() + stored).not.toContain(family.secrets[0]);
  await expectSound(page);
});

test('the holder sees each person and gives one of them something else', async ({ page }) => {
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  family.own = {
    name: 'Família de Ana',
    shares: [everyTv, theAir, theList],
    members: [
      person(DAUGHTER, 'Filha'),
      person(VISIT, 'Visita', { kind: 'guest', until: tomorrow, length: 'day', shares: [oneTv] }),
    ],
  };
  family.others = [
    {
      id: '00000000-0000-4000-8000-000000000191',
      name: 'Família do Irmão',
      role: 'member',
      shares: null,
      members: [
        person(HOLDER, 'Irmão', { isOwner: true, kind: null, paused: null, shares: null }),
        person('00000000-0000-4000-8000-000000000081', GUEST.displayName, { shares: null }),
      ],
    },
  ];
  await page.goto('/familia');
  await expect(page.getByText('Tudo da família')).toBeVisible();
  await expect(page.getByRole('button', { name: '+ 1 dia' })).toBeVisible();
  await expectSound(page);

  await page.getByRole('link', { name: 'Filha' }).click();
  await page.getByRole('switch', { name: 'Ar da Sala' }).click();
  await expect(page.getByText('Só para esta pessoa')).toBeVisible();
  await expectSound(page);
  await page.getByRole('button', { name: 'Salvar' }).click();
  await expect(page).toHaveURL(/\/familia$/);
  expect(family.writes).toEqual([
    {
      route: `PUT /members/${DAUGHTER}`,
      body: { shares: [{ module: 'module:climate', itemId: null, scopes: [] }] },
    },
  ]);
});

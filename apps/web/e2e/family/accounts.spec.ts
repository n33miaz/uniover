import type { BrowserContext, Page } from '@playwright/test';
import { GUEST, type IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { type PeopleMock, mockPeopleApi } from '../settings/people-mock';
import { DAUGHTER, mockFamilyApi } from './family-mock';
import { LONG_NAME, NOON, controls, fillFamily } from './look-checks';

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const ID = (n: number) => `00000000-0000-4000-8000-0000000003${String(n).padStart(2, '0')}`;
const NEIGHBOR = ID(1);
const AT = '2026-10-10T12:00:00Z';

let identity: IdentityMock;
let people: PeopleMock;
/** What was asked about the accounts, in order. */
let asked: string[];

const account = (id: string, displayName: string, more: object = {}) => ({
  id,
  displayName,
  email: `${id.slice(-3)}@exemplo.com`,
  password: GUEST.password,
  createdAt: AT,
  disabledAt: null,
  permissions: ['module:tv'],
  ...more,
});

/** One person of the family, and one account of each kind outside it. The account of the session is the last one. */
async function start(
  context: BrowserContext,
  page: Page,
  who: 'owner' | 'manager' | 'guest',
  name = 'Vizinho',
) {
  identity = await mockIdentityApi(context);
  fillFamily(await mockFamilyApi(context, identity));
  people = await mockPeopleApi(context, identity);
  people.managers.add(ID(2));
  people.manages = who === 'manager';
  identity.guests.push(
    account(DAUGHTER, 'Filha'),
    account(NEIGHBOR, name, { pausedAt: AT }),
    account(ID(2), 'Gerente'),
    account(ID(3), 'Antigo', { disabledAt: AT }),
    account(ID(4), 'Comum'),
    account('00000000-0000-4000-8000-000000000081', GUEST.displayName),
  );
  identity.role = who === 'owner' ? 'owner' : 'guest';
  identity.loggedIn = true;
  identity.seedInvite('Convidada Nova');
  asked = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname.replace('/api/v1/identity', '');
    if (/^\/(guests|guest-invites|people-usage)/.test(path)) {
      asked.push(`${request.method()} ${path}`);
    }
  });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.clock.setFixedTime(NOON);
}

const group = (page: Page) => page.locator('app-family-accounts section');
const names = (page: Page) => group(page).locator('.ui-row-title').allTextContents();

test('an account that administers nobody asks nothing new and sees no extra group', async ({
  context,
  page,
}) => {
  await start(context, page, 'guest');
  await page.goto('/familia');
  await expect(page.getByRole('heading', { name: 'Links esperando' })).toBeVisible();
  await settle(page);
  await expect(group(page)).toHaveCount(0);
  expect(asked).toEqual([]);
});

test('the owner sees each person once, and the open invites', async ({ context, page }) => {
  await start(context, page, 'owner');
  await page.goto('/familia');
  await expect(group(page)).toBeVisible();
  // The account of the session of a guest is one more account for the owner.
  expect(await names(page)).toEqual([
    'Vizinho',
    'Gerente',
    'Comum',
    GUEST.displayName,
    'Antigo',
    'Convidada Nova',
  ]);
  await expect(page.locator('main').getByText('Filha', { exact: true })).toHaveCount(1);
  const found = await controls(page);
  expect(found.slice(-5)).toEqual([
    'link Vizinho Pausado',
    'link Gerente Admin',
    'link Comum',
    `link ${GUEST.displayName}`,
    'button Remover convite de Convidada Nova',
  ]);
});

test('a manager who is not the owner sees what the old screen gave, and nothing more', async ({
  context,
  page,
}) => {
  await start(context, page, 'manager');
  await page.goto('/familia');
  await expect(group(page)).toBeVisible();
  const here = await names(page);
  expect(here).toEqual(['Vizinho', 'Comum', 'Antigo']);
  await page.goto('/ajustes/pessoas');
  const old = page.locator('app-guests-section .person .ui-row-title');
  await expect(old).toHaveCount(4);
  expect((await old.allTextContents()).map((name) => name.trim())).toEqual(['Filha', ...here]);
});

test('a row opens the right account', async ({ context, page }) => {
  await start(context, page, 'owner');
  await page.goto('/familia');
  await group(page).getByRole('link', { name: 'Vizinho' }).click();
  await expect(page).toHaveURL(new RegExp(`/ajustes/pessoas\\?pessoa=${NEIGHBOR}$`));
  await expect(page.getByRole('heading', { name: 'Vizinho' })).toBeVisible();
});

test('an invite leaves after the question, and the focus stays on the page', async ({
  context,
  page,
}) => {
  await start(context, page, 'owner');
  await page.goto('/familia');
  await page.getByRole('button', { name: 'Remover convite de Convidada Nova' }).click();
  const no = group(page).getByRole('button', { name: 'Voltar' });
  await expect(no).toBeFocused();
  expect(identity.invites[0].status).toBe('pending');
  await settle(page);
  await expectNoA11yViolations(page);
  await group(page).getByRole('button', { name: 'Remover', exact: true }).click();
  await expect(group(page).getByText('Convidada Nova')).toHaveCount(0);
  expect(identity.invites[0].status).toBe('revoked');
  await expect(page.locator('body')).not.toBeFocused();
});

test('the family opens when the accounts fail, and when they are slow', async ({
  context,
  page,
}) => {
  await start(context, page, 'owner');
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let fails = true;
  await context.route('**/api/v1/identity/guests', async (route) => {
    await held;
    return fails ? route.abort('internetdisconnected') : route.fallback();
  });
  await page.goto('/familia');
  await expect(page.getByRole('link', { name: 'Filha' })).toBeVisible();
  await expect(group(page)).toHaveCount(0);
  release();
  await expect(group(page).getByRole('alert')).toHaveText('Não deu para abrir as outras contas.');
  await expect(page.getByRole('link', { name: 'Filha' })).toBeVisible();
  fails = false;
  await group(page).getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect(group(page).getByRole('link', { name: 'Vizinho' })).toBeVisible();
});

for (const who of ['owner', 'manager'] as const) {
  for (const width of [360, 412, 1280]) {
    test(`the accounts are sound at ${width} px for the ${who}, light and dark, with a name of 40 letters`, async ({
      context,
      page,
    }) => {
      await start(context, page, who, LONG_NAME);
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/familia');
      await expect(group(page)).toBeVisible();
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await settle(page);
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
        const shots = process.env['FAMILY_SHOTS'];
        if (shots) {
          const name = `accounts-${who}-${width}-${colorScheme}`;
          await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
        }
      }
      const cut = await group(page)
        .locator('.ui-row-title, .ui-row-sub, h2, .ui-btn, .ui-chip')
        .evaluateAll((texts) =>
          texts.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent?.trim()),
        );
      expect(cut).toEqual([]);
    });
  }
}

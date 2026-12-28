import { GUEST } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { expectSound, startFamily } from './family-checks';
import {
  DAUGHTER,
  type FamilyMock,
  HOLDER,
  LINK,
  VISIT,
  everyTv,
  oneTv,
  person,
  theAir,
  theList,
} from './family-mock';

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let family: FamilyMock;

test.beforeEach(async ({ context, page }) => {
  family = await startFamily(context, page);
});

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

test('who holds the family cancels a link that nobody used', async ({ page }) => {
  const hours = (count: number) => new Date(Date.now() + count * 3_600_000).toISOString();
  family.own = { name: 'Família de Ana', shares: [everyTv], members: [] };
  family.links = [
    { id: LINK, createdAt: hours(-1), expiresAt: hours(47), kind: 'guest', length: 'weekend' },
    { id: DAUGHTER, createdAt: hours(-2), expiresAt: hours(1), kind: 'family', length: null },
  ];
  await page.goto('/familia');
  const links = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'Links esperando' }) });
  await expect(links.getByRole('listitem')).toHaveCount(2);
  await expect(links).toContainText('Fim de semana');
  await expectSound(page);

  await links.getByRole('button', { name: 'Cancelar' }).first().click();
  await expect(links.getByRole('listitem')).toHaveCount(1);
  await links.getByRole('button', { name: 'Cancelar' }).click();
  await expect(links).toHaveCount(0);
  expect(family.writes.map(({ route }) => route)).toEqual([
    `POST /invites/${LINK}/revoke`,
    `POST /invites/${DAUGHTER}/revoke`,
  ]);
});

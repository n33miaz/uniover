import { GUEST } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectSound, startFamily, widenRowWords } from './family-checks';
import {
  DAUGHTER,
  type FamilyMock,
  HOLDER,
  LINK,
  ROOM_TV,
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
  // A device without the sheet to send: the button copies the link.
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { value: undefined });
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => undefined } });
  });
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
  await page.getByRole('button', { name: 'Copiar Link' }).click();
  await expect(page.getByRole('button', { name: 'Copiado' })).toBeVisible();
  await expectSound(page);
});

test('a guest starts with nothing chosen, and no link is created for nothing', async ({ page }) => {
  await page.goto('/familia/convidar');
  await page.getByRole('radio', { name: 'Convidado' }).check();
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Criar Link' })).toBeDisabled();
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
  await expect(page.getByRole('link', { name: 'Filha', exact: true })).toBeVisible();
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
  // The words of an end change with the hour of the day: the clock of the page stands still.
  const now = new Date(2026, 9, 20, 12);
  await page.clock.setFixedTime(now);
  const hours = (count: number) => new Date(now.getTime() + count * 3_600_000).toISOString();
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

test('the longest end of a link fits in one line', async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 9, 20, 0, 8));
  family.own = { name: 'Família de Ana', shares: [everyTv], members: [] };
  const link = { createdAt: new Date(2026, 9, 19).toISOString(), kind: 'guest', length: 'weekend' };
  family.links = [
    { ...link, id: LINK, expiresAt: new Date(2026, 9, 21, 23, 8).toISOString() },
    // Almost a year away: the only end that says its year.
    { ...link, id: DAUGHTER, expiresAt: new Date(2027, 10, 23, 23, 59).toISOString() },
  ];
  await page.goto('/familia');
  await expect(page.getByText('Vale até amanhã, 23h08')).toBeVisible();
  await expect(page.getByText('Vale até 23/11/2027, 23h59')).toBeVisible();
  await expectSound(page);
  await widenRowWords(page);
  await expectSound(page);
});

test('every account reaches the family from Configurações', async ({ page }) => {
  await page.goto('/ajustes');
  await page.getByRole('searchbox').fill('convidar');
  await expect(page.locator('.results a').first()).toContainText('Família');
  await page.getByRole('searchbox').fill('');
  const row = page.getByRole('link', { name: /^Família/ });
  await expect(row.locator('app-admin-mark')).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await row.click();
  await expect(page).toHaveURL(/\/familia$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Família' })).toBeVisible();
  await page.getByRole('button', { name: 'Voltar às Configurações' }).click();
  await expect(page).toHaveURL(/\/ajustes$/);
});

test('a module opens "Convidar" with its thing chosen, and an unknown one changes nothing', async ({
  page,
}) => {
  await page.goto(`/familia/convidar?modulo=module:tv&coisa=${ROOM_TV}`);
  await expect(page.getByRole('switch', { name: 'TV da Sala' })).toBeChecked();
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(1);
  await expectSound(page);

  await page.goto(`/familia/convidar?modulo=module:tv&coisa=${VISIT}`);
  await expect(page.getByRole('switch', { name: 'Todas as TVs' })).toBeChecked();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the end of an access is said once, before it and after it', async ({ page }) => {
  const HOUR = 3_600_000;
  const mine = {
    kind: 'guest',
    until: new Date(Date.now() + HOUR).toISOString(),
    length: 'day',
    shares: null,
  };
  family.others = [
    {
      id: '00000000-0000-4000-8000-000000000191',
      name: 'Família do Irmão',
      role: 'member',
      shares: null,
      members: [
        person(HOLDER, 'Irmão', { isOwner: true, kind: null, paused: null, shares: null }),
        person('00000000-0000-4000-8000-000000000081', GUEST.displayName, mine),
      ],
    },
  ];
  const notice = page.locator('app-family-notice [role="status"]');
  const close = page.getByRole('button', { name: 'Fechar o aviso' });
  for (const path of ['/', '/tv', '/familia']) {
    await page.goto(path);
    await expect(notice).toHaveCount(1);
    await expect(notice).toContainText('Seu acesso acaba');
    await expectNoHorizontalScroll(page);
  }
  await expectSound(page);
  await close.click();
  await expect(notice).toHaveCount(0);

  // Closing the notice of before the end does not hide the one of after it.
  await page.clock.setFixedTime(new Date(Date.now() + HOUR + 60_000));
  await page.goto('/familia');
  await expect(notice).toHaveCount(1);
  await expect(notice).toContainText('Seu acesso acabou.');
  await close.click();
  await page.reload();
  await expect(page.getByText('Família do Irmão')).toBeVisible();
  await expect(notice).toHaveCount(0);
});

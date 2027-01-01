import { expect, test } from '../fixtures';
import { expectSound, startFamily, widenRowWords } from './family-checks';
import { DAUGHTER, VISIT } from './family-mock';

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

test('who holds the things removes who came by the old ways', async ({ context, page }) => {
  const family = await startFamily(context, page);
  family.before.tv = { [DAUGHTER]: 'Filha', [VISIT]: 'Visita' };
  family.before.pc = { [DAUGHTER]: 'Filha' };
  family.before.list = { [DAUGHTER]: 'Filha', [VISIT]: 'Visita' };
  await page.goto('/familia');
  const before = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'De antes' }) });
  const daughter = before.getByRole('listitem').filter({ hasText: 'Filha' });
  await expect(before.getByRole('listitem')).toHaveCount(2);
  await expect(daughter.locator('.ui-row-sub')).toHaveText([
    'TV da Sala',
    'Mesa',
    'Lista de compras',
  ]);
  await expectSound(page);

  await daughter.getByRole('button', { name: 'Remover' }).click();
  await expect(before).toContainText('Remover esta pessoa? O acesso para agora.');
  await expect(daughter.getByRole('button', { name: 'Voltar' })).toBeFocused();
  await expectSound(page);
  expect(family.writes).toEqual([]);

  await daughter.getByRole('button', { name: 'Remover' }).click();
  await expect(daughter).toHaveCount(0);
  await expect(before.getByRole('listitem')).toHaveCount(1);
  expect(family.writes).toHaveLength(3);
  expect(family.writes).toEqual(
    expect.arrayContaining([
      { route: 'PUT tv', body: { userIds: [VISIT] } },
      { route: `DELETE pc ${DAUGHTER}`, body: null },
      { route: `PUT list ${DAUGHTER}`, body: { deleted: true } },
    ]),
  );
});

test('who entered a list by an old link leaves it, and Compras opens their own', async ({
  context,
  page,
}) => {
  const family = await startFamily(context, page, ['module:tv', 'module:shopping']);
  family.before.joined = 'Vizinho';
  await page.goto('/compras/lista');
  const rice = page.locator('.ui-row-title', { hasText: 'Arroz' });
  await expect(rice).toBeVisible();

  await page.goto('/familia');
  const row = page.getByRole('listitem').filter({ hasText: 'Vizinho' });
  await expect(row.locator('.ui-row-sub')).toHaveText(['Lista de compras']);
  await expectSound(page);

  await row.getByRole('button', { name: 'Sair' }).click();
  await expect(row).toContainText('Sair desta lista? O acesso para agora.');
  await expect(row.getByRole('button', { name: 'Voltar' })).toBeFocused();
  await expectSound(page);
  expect(family.writes).toEqual([]);

  // No signal: the row stays, and says so.
  family.before.offline = true;
  await row.getByRole('button', { name: 'Sair' }).click();
  await expect(page.getByRole('alert')).toHaveText('Sem sinal. Tente de novo quando voltar.');
  await expect(row).toBeVisible();
  await expectSound(page);

  family.before.offline = false;
  await row.getByRole('button', { name: 'Sair' }).click();
  await expect(row).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'De antes' })).toHaveCount(0);
  expect(family.writes).toEqual([{ route: 'POST list/leave', body: null }]);

  await page.goto('/compras/lista');
  await expect(page.getByRole('textbox', { name: 'Adicionar à lista' })).toBeVisible();
  await expect(rice).toHaveCount(0);
});

test('the longest end of an old link fits in one line', async ({ context, page }) => {
  await startFamily(context, page, ['module:tv', 'module:shopping']);
  await page.clock.setFixedTime(new Date(2026, 9, 20, 0, 8));
  const expiresAt = new Date(2027, 10, 23, 23, 59).toISOString();
  await context.route('**/api/v1/shopping/group/invites', (route) =>
    route.fulfill({ json: [{ id: 'invite-1', expiresAt }] }),
  );
  await page.goto('/familia');
  await expect(page.getByText('Vale até 23/11/2027, 23h59')).toBeVisible();
  await expectSound(page);
  await widenRowWords(page);
  await expectSound(page);
});

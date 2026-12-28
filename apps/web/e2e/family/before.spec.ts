import { expect, test } from '../fixtures';
import { expectSound, startFamily } from './family-checks';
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

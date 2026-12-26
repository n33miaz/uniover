import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { mockPeopleApi } from '../settings/people-mock';
import { mockSystemApi } from '../system/system-mock';
import { MockTv, TvMock, installFakeEventSource, mockTvApi } from './tv-mock';

const SALA: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Sala',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android'],
};
const QUARTO: MockTv = {
  ...SALA,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Quarto',
  isDefault: false,
  agentSlug: 'pc-quarto',
};
const BRUNO = '00000000-0000-4000-8000-000000000051';
const LONG = '00000000-0000-4000-8000-000000000052';
const CRIS = '00000000-0000-4000-8000-000000000053';
const BY_LINK = '00000000-0000-4000-8000-000000000099';
const LONG_NAME = 'Pessoa de Teste com um Nome Muito Comprido que Não Cabe na Linha';

// O Playwright não intercepta o que passa pelo service worker. A tela mais estreita que o app atende.
test.use({ serviceWorkers: 'block', viewport: { width: 360, height: 664 } });

let identity: IdentityMock;
let tv: TvMock;

const guest = (id: string, displayName: string, permissions: string[], pausedAt?: string) => ({
  id,
  displayName,
  email: `${id}@exemplo.com`,
  password: 'frase-longa-de-teste',
  createdAt: '2026-10-19T15:00:00Z',
  disabledAt: null,
  pausedAt,
  permissions,
});

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  identity.stepUpValid = true;
  identity.guests.push(
    guest(BRUNO, 'Bruno', ['module:tv', 'tv:control']),
    guest(LONG, LONG_NAME, ['module:tv'], '2026-12-01T10:00:00Z'),
    guest(CRIS, 'Cris', ['module:training']),
  );
  tv = await mockTvApi(context, identity);
  await mockPeopleApi(context, identity);
  const system = await mockSystemApi(context, identity);
  system.computers.push(
    ...['pc-casa', 'pc-quarto'].map((slug) => ({
      slug,
      name: slug,
      platform: 'windows',
      online: true,
      revoked: false,
    })),
  );
  // A lista como a API a manda hoje: ela diz de quem é cada TV.
  await context.route('**/api/v1/tv/tvs', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const items = (tv.tvs ?? []).map((item) => ({ ...item, isOwner: true }));
    return route.fulfill({ json: { items } });
  });
  await installFakeEventSource(page);
  tv.tvs = [{ ...SALA }, { ...QUARTO }];
  tv.members[SALA.id] = [BRUNO];
  tv.members[QUARTO.id] = [LONG];
  tv.names = { [BRUNO]: 'Bruno', [LONG]: LONG_NAME };
});

const writes = () =>
  tv.requests.filter((r) => r.method === 'PUT' && r.path.endsWith('/members')).map((r) => r.body);

async function expectSound(page: Page, shot: string) {
  await settle(page);
  await screenshot(page, `test-results/shots/tv-people-${shot}-${test.info().project.name}.png`);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

test('the administrator chooses who uses the TV in the share sheet, by the keyboard, in one request', async ({
  page,
}) => {
  await page.goto('/tv');
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await page.getByRole('button', { name: 'Compartilhar TV' }).click();
  const sheet = page.getByRole('dialog', { name: 'Compartilhar TV' });
  const long = sheet.getByRole('switch', { name: LONG_NAME });
  await expect(sheet.getByRole('switch', { name: 'Bruno' })).toBeChecked();
  await expect(long).not.toBeChecked();
  await expect(sheet.getByText('Pausado')).toBeVisible();
  await expect(sheet.getByRole('switch', { name: 'Cris' })).toHaveAccessibleDescription(
    /Ainda não vê a TV/,
  );
  // O nome comprido fica numa linha só: a linha dele tem a altura das outras.
  const height = async (name: string) =>
    (await sheet.locator('label', { hasText: name }).boundingBox())!.height;
  expect(await height(LONG_NAME)).toBeCloseTo(await height('Bruno'), 1);
  await expectSound(page, 'sheet');

  await long.focus();
  await page.keyboard.press('Space');
  await sheet.getByRole('switch', { name: 'Bruno' }).focus();
  await page.keyboard.press('Space');
  expect(writes()).toEqual([]);
  // Alguém aceitou um link com a folha aberta.
  tv.members[SALA.id] = [BRUNO, BY_LINK];

  await sheet.getByRole('button', { name: 'Salvar' }).focus();
  await page.keyboard.press('Enter');
  await expect(sheet.getByRole('group', { name: 'Tirar Bruno desta TV?' })).toBeFocused();
  await expectSound(page, 'ask');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(sheet.getByText('Pronto. A lista desta TV foi salva.')).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeFocused();
  expect(writes()).toEqual([{ userIds: [BY_LINK, LONG] }]);
});

test('the sheet that edits a TV shows the same rows and asks before it takes somebody out', async ({
  page,
}) => {
  await page.goto('/ajustes/sistema');
  await page.getByRole('button', { name: /^Sala/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar TV' });
  await expect(sheet.getByRole('switch', { name: 'Bruno' })).toBeChecked();
  await expect(sheet.getByText('Pausado')).toBeVisible();
  await expect(sheet.getByRole('switch', { name: 'Cris' })).toHaveAccessibleDescription(
    /Ainda não vê a TV/,
  );
  await sheet.getByRole('switch', { name: 'Bruno' }).click();
  // Desligado até haver o que salvar: um botão desligado não recebe o foco.
  await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeEnabled();
  await sheet.getByRole('button', { name: 'Salvar' }).focus();
  await page.keyboard.press('Enter');
  await expect(sheet.getByRole('group', { name: 'Tirar Bruno desta TV?' })).toBeFocused();
  expect(writes()).toEqual([]);
  await expectSound(page, 'edit-ask');
  await sheet.getByRole('button', { name: 'Voltar', exact: true }).click();
  await expect(sheet.getByRole('button', { name: 'Salvar' })).toBeFocused();
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await sheet.getByRole('button', { name: 'Tirar', exact: true }).click();
  await expect(sheet).toBeHidden();
  expect(writes()).toEqual([{ userIds: [] }]);
});

test('joining by a link while the sheet that edits a TV is open is not undone by saving it', async ({
  page,
}) => {
  await page.goto('/ajustes/sistema');
  await page.getByRole('button', { name: /^Sala/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar TV' });
  await sheet.getByRole('switch', { name: LONG_NAME }).click();
  tv.members[SALA.id] = [BRUNO, BY_LINK];
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(sheet).toBeHidden();
  expect(tv.members[SALA.id]).toContain(BY_LINK);
});

test('the page of a person has a switch for each TV, reached from the line of the person', async ({
  page,
}) => {
  await page.goto('/ajustes/tvs-por-pessoa');
  await expect(page.locator('li.person', { hasText: 'Bruno' })).toBeVisible();
  const height = async (name: string) =>
    (await page.locator('li.person .name', { hasText: name }).boundingBox())!.height;
  expect(await height(LONG_NAME)).toBeCloseTo(await height('Bruno'), 1);
  await expectSound(page, 'by-person');
  await page.getByRole('link', { name: 'Mudar as TVs de Bruno' }).click();
  await expect(page).toHaveURL(new RegExp(`/ajustes/pessoas\\?pessoa=${BRUNO}$`));

  const tvs = page.getByRole('region', { name: 'TVs', exact: true });
  await expect(tvs.getByRole('switch', { name: 'Sala' })).toBeChecked();
  await tvs.getByRole('switch', { name: 'Quarto' }).click();
  await tvs.getByRole('button', { name: 'Salvar' }).click();
  await expect(tvs.getByText('Pronto.')).toBeVisible();
  expect(writes()).toEqual([{ userIds: [LONG, BRUNO] }]);
  await expectSound(page, 'person');
});

test('a person without the TV module is told as such, down to the permissions', async ({
  page,
}) => {
  await page.goto(`/ajustes/pessoas?pessoa=${CRIS}`);
  await expect(page.getByText('Cris ainda não vê a TV: falta a permissão.')).toBeVisible();
  await expectSound(page, 'no-module');
  await page.getByRole('button', { name: 'Ver Permissões' }).click();
  await expect(page.getByRole('dialog', { name: 'Permissões de Cris' })).toBeVisible();
});

test('connecting a TV ends by asking who else uses it, and one touch skips it', async ({
  context,
  page,
}) => {
  tv.nearby['pc-sala'] = {
    status: 'ok',
    items: [{ id: 'n1', kind: 'samsung', name: 'Samsung UN50', controlled: true }],
  };
  await context.route('**/api/v1/tv/config', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({
          json: { agents: [{ slug: 'pc-sala', name: 'pc-da-sala', online: true }] },
        })
      : route.fallback(),
  );
  await page.goto('/tv');
  await page.locator('.tv > header.head h1 button').click();
  await page.getByRole('button', { name: 'Conectar nova TV' }).click();
  const dialog = page.getByRole('dialog', { name: 'Conectar nova TV' });
  await dialog.getByRole('button', { name: 'Samsung UN50' }).click();
  await dialog.getByRole('button', { name: 'Já aceitei' }).click();
  await dialog.getByRole('button', { name: 'Abrir o controle' }).click();

  await expect(dialog.getByRole('heading', { name: 'Quem Mais Usa Esta TV?' })).toBeFocused();
  await expect(dialog.getByRole('switch', { name: 'Bruno' })).not.toBeChecked();
  // Pular fica à vista, sem rolar.
  await expect(dialog.getByRole('button', { name: 'Agora Não' })).toBeInViewport({ ratio: 1 });
  await expectSound(page, 'connect');
  await dialog.getByRole('button', { name: 'Agora Não' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Samsung UN50' })).toBeVisible();
  expect(writes()).toEqual([]);
});

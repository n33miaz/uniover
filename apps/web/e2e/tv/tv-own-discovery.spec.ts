import { Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import {
  HOT_STATE,
  MockTv,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  sseUrls,
  waitForTvStream,
} from './tv-mock';

const ME = '00000000-0000-4000-8000-000000000071';
const CASA: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Casa',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android'],
};
/** A TV que o PC da própria conta controla. */
const MINE: MockTv = {
  ...CASA,
  id: '33333333-3333-4333-8333-333333333333',
  name: 'TV da Alice',
  isDefault: false,
  agentSlug: 'pc-alice',
};
/** Controlada por outro PC da conta, mas ela não a vê. */
const UNSEEN: MockTv = {
  ...CASA,
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Sótão',
  isDefault: false,
  agentSlug: 'pc-sotao',
};
const CONTROLLED = { id: 'n1', kind: 'android', name: 'TCL C7', controlled: true };
const OTHER = { id: 'n2', kind: 'android', name: 'TCL S65', controlled: false };

// O Playwright não intercepta o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  identity.guests.push({
    id: ME,
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: ['module:tv', 'tv:control'],
  });
  identity.role = 'guest';
  identity.loggedIn = true;
  tv.tvs = [CASA, MINE, UNSEEN].map((item) => ({ ...item }));
});

const menu = (page: Page) => page.getByRole('dialog', { name: 'Mais opções' });
const addDialog = (page: Page) => page.getByRole('dialog', { name: 'Conectar nova TV' });
const sent = (method: string, path: string) =>
  tv.requests.filter((r) => r.method === method && r.path === path);

async function openMenu(page: Page) {
  await page.goto('/tv');
  await expect.poll(() => sseUrls(page).then((urls) => urls.length)).toBeGreaterThan(0);
  await settle(page);
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await expect(menu(page)).toBeVisible();
}

async function expectSound(page: Page) {
  await settle(page);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

test('an account connects any TV its own PC finds, without creating one', async ({ page }) => {
  tv.members[MINE.id] = [ME];
  tv.ownPcs = [
    { slug: 'pc-novo', name: 'pc-novo', online: true },
    { slug: 'pc-sotao', name: 'pc-do-sotao', online: true },
    { slug: 'pc-alice', name: 'pc-da-alice', online: true },
  ];
  tv.nearby['pc-alice'] = { status: 'ok', items: [CONTROLLED, OTHER] };
  await openMenu(page);
  await expectSound(page);
  await menu(page).getByRole('button', { name: 'Conectar nova TV' }).click();
  const dialog = addDialog(page);
  await dialog.getByRole('button', { name: 'Começar' }).click();

  // Sem TV, ou com uma que a conta não vê: a frase na linha, fora da escolha.
  for (const name of [/pc-novo/, /pc-do-sotao/]) {
    const row = dialog.getByRole('radio', { name });
    await expect(row).toBeDisabled();
    await expect(row).toContainText('Este PC não tem uma TV no UniOver.');
  }
  await expect(dialog.getByRole('radio', { name: /pc-da-alice/ })).toBeChecked();
  await expectSound(page);

  await dialog.getByRole('button', { name: 'Procurar TVs' }).click();
  await expect(dialog.getByRole('heading', { name: 'TVs encontradas' })).toBeFocused();
  await dialog.getByRole('radio', { name: /TCL S65/ }).click();
  await dialog.getByRole('button', { name: 'Conectar esta TV' }).click();

  await dialog.getByRole('button', { name: 'Mostrar o código na TV' }).click();
  await dialog.getByLabel('Código da TV (0-9 e A-F)').fill('A3F09C');
  await dialog.getByRole('button', { name: 'Conectar', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'TV conectada' })).toBeFocused();
  await expect(dialog).toContainText('Só você vê.');
  await dialog.getByLabel('Apelido (opcional)').fill('Sala');
  await dialog.getByRole('button', { name: 'Concluir' }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Sala' })).toBeVisible();

  expect(sent('POST', '/tvs/nearby/select').map((r) => r.body)).toEqual([
    { agentSlug: 'pc-alice', tvId: 'n2' },
  ]);
  expect(sent('POST', '/pair').map((r) => r.tvId)).toEqual([MINE.id, MINE.id]);
  expect(sent('POST', '/tvs')).toEqual([]);
  expect(tv.denied).toEqual([]);
});

test('an account the TV was only shared with cannot pair it, and may still connect one', async ({
  page,
}) => {
  tv.members[CASA.id] = [ME];
  tv.state = { ...HOT_STATE, connection: 'not_paired' };
  await openMenu(page);
  await waitForTvStream(page, tv, { tvId: CASA.id });
  await emitSse(page, 'tv.state', tv.state);
  await expect(menu(page).getByRole('button', { name: 'Conectar nova TV' })).toBeVisible();
  await expect(menu(page).locator('a[href="/conectar"]')).toHaveCount(0);
  await expectSound(page);
  await page.keyboard.press('Escape');

  const notice = page.locator('.tv-notice.shown');
  await expect(notice).toContainText('Peça a quem administra o app para parear a TV.');
  await expect(notice.getByRole('button')).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  expect(sent('GET', '/tvs/nearby')).toEqual([]);
  expect(sent('POST', '/pair')).toEqual([]);
  expect(tv.denied).toEqual([]);
});

test('an account without a PC gets the step by step, with what works on this device', async ({
  page,
}, info) => {
  tv.members[CASA.id] = [ME];
  await openMenu(page);
  await menu(page).getByRole('button', { name: 'Conectar nova TV' }).click();
  const dialog = addDialog(page);
  await expect(dialog).toBeVisible();
  await expect(menu(page)).toBeHidden();
  await expectSound(page);
  await dialog.getByRole('button', { name: 'Começar' }).click();
  await expect(dialog.getByRole('heading', { name: 'Por onde conectar a TV?' })).toBeFocused();
  const app = dialog.getByRole('link', { name: 'Baixar o app' });
  if (info.project.name === 's23-fe') await expect(app).toHaveAttribute('href', '/instalar');
  else await expect(app).toHaveCount(0);
  await expect(dialog.getByRole('link', { name: 'Usar um computador da casa' })).toHaveAttribute(
    'href',
    '/conectar',
  );
  await expectSound(page);
  await expect(page).toHaveURL(/\/tv\/?$/);
  expect(tv.denied).toEqual([]);
});

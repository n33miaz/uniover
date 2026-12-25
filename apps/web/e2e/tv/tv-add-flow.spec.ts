import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { MockTv, TvMock, installFakeEventSource, mockTvApi, sseUrls } from './tv-mock';

const CASA: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Casa',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
};
const QUARTO: MockTv = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Quarto',
  isDefault: false,
  agentSlug: 'pc-quarto',
  kind: 'samsung',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.samsung'],
};

/** Os PCs pareados, como `GET /config` traz em `agents`: o da sala ainda não tem TV. */
const AGENTS = [
  { slug: 'pc-escritorio', name: 'pc-do-escritorio', online: false },
  { slug: 'pc-sala', name: 'pc-da-sala', online: true },
  { slug: 'pc-casa', name: 'pc-de-casa', online: true },
];
const SAMSUNG = { id: 'n1', kind: 'samsung', name: 'Samsung UN50', controlled: true };
const NEIGHBOR = { id: 'n2', kind: 'android', name: 'TCL S65', controlled: false };
const ANDROID = { id: 'n3', kind: 'android', name: 'TCL C7', controlled: true };

// O Playwright não intercepta o que passa pelo service worker (no WebKit ele assume a página logo depois de abrir).
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  identity.loggedIn = true;
  // A passkey já confirmada há pouco: criar a TV não abre a confirmação.
  identity.stepUpValid = true;
  tv.tvs = [CASA, QUARTO].map((item) => ({ ...item }));
  await context.route('**/api/v1/tv/config', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 200, json: { agents: AGENTS } })
      : route.fallback(),
  );
});

const switcherButton = (page: Page) => page.locator('.tv > header.head h1 button');
const switchDialog = (page: Page) => page.getByRole('dialog', { name: 'Escolher a TV' });
const addDialog = (page: Page) => page.getByRole('dialog', { name: 'Conectar nova TV' });
const created = () => tv.tvs?.find((item) => item.agentSlug === 'pc-sala');

async function openAdd(page: Page) {
  await page.goto('/tv');
  await expect.poll(() => sseUrls(page).then((urls) => urls.length)).toBeGreaterThan(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Casa' })).toBeVisible();
  await settle(page);
  await switcherButton(page).click();
  await expect(switchDialog(page)).toBeVisible();
  // Conta os modais abertos a cada mudança: a folha de trocar sai antes de o passo a passo abrir.
  await page.evaluate(() => {
    const count = () => document.querySelectorAll('dialog[open]').length;
    const box = document.body as HTMLElement & { maxOpenDialogs?: number };
    box.maxOpenDialogs = count();
    new MutationObserver(() => {
      box.maxOpenDialogs = Math.max(box.maxOpenDialogs ?? 0, count());
    }).observe(document.body, { subtree: true, childList: true, attributeFilter: ['open'] });
  });
  await switchDialog(page).getByRole('button', { name: 'Conectar nova TV' }).click();
  await expect(switchDialog(page)).toBeHidden();
  await expect(addDialog(page)).toBeVisible();
  const maxOpen = await page.evaluate(
    () => (document.body as HTMLElement & { maxOpenDialogs?: number }).maxOpenDialogs,
  );
  expect(maxOpen).toBe(1);
}

async function expectSound(page: Page) {
  await settle(page);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

test('connects a new Samsung from the remote and switches to it', async ({ page }) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [SAMSUNG, NEIGHBOR] };
  await openAdd(page);
  const dialog = addDialog(page);

  await expect(dialog).toContainText('Passo 1 de 6');
  await expect(
    dialog.getByRole('heading', { name: 'A TV é conectada pelo PC da sua casa' }),
  ).toBeVisible();
  await dialog.getByRole('button', { name: 'Começar' }).click();
  await expect(dialog).toContainText('Passo 2 de 6');
  await expect(dialog.getByRole('radio', { name: /pc-da-sala/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await expect(dialog.getByRole('radio', { name: /pc-do-escritorio/ })).toBeDisabled();
  // O PC que já tem TV continua escolhível: reconecta a TV dele.
  await expect(dialog.getByRole('radio', { name: /pc-de-casa/ })).toBeEnabled();
  await expect(dialog.getByRole('radio').locator('.ui-chip')).toHaveCount(0);
  await expectSound(page);

  await dialog.getByRole('button', { name: 'Procurar TVs' }).click();
  await expect(dialog.getByRole('heading', { name: 'TVs encontradas' })).toBeFocused();
  // Toda TV achada pode ser escolhida, sem selo nenhum ao lado.
  await expect(dialog.getByRole('radio', { name: /TCL S65/ })).toBeEnabled();
  await expect(dialog.getByRole('radio').locator('.ui-chip')).toHaveCount(0);
  await expect(dialog).not.toContainText('Outra TV');
  await dialog.getByRole('button', { name: 'Conectar esta TV' }).click();

  await expect(dialog.getByRole('heading', { name: 'Aceite o aviso na TV' })).toBeVisible();
  await expect(dialog.locator('.ring')).toContainText(/^\s*\d+\s*$/);
  const confirm = dialog.getByRole('button', { name: 'Já apertei Permitir' });
  await expect(confirm).toBeVisible();
  expect(tv.requests.filter((r) => r.method === 'POST' && r.path === '/tvs')).toEqual([
    expect.objectContaining({ body: { agentSlug: 'pc-sala', name: 'Samsung UN50' } }),
  ]);
  expect(
    tv.requests.filter((r) => r.method === 'POST' && r.path === '/permission/request'),
  ).toEqual([expect.objectContaining({ tvId: created()?.id })]);
  await expectSound(page);

  await confirm.click();
  await expect(dialog.getByRole('heading', { name: 'TV conectada' })).toBeFocused();
  await expect(dialog).toContainText('Passo 6 de 6');
  await dialog.getByLabel('Apelido (opcional)').fill('Sala');
  await expectSound(page);
  await dialog.getByRole('button', { name: 'Concluir' }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Sala' })).toBeVisible();
});

test('pairs a new Android TV with the code it shows', async ({ page }) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [ANDROID] };
  await openAdd(page);
  const dialog = addDialog(page);
  await dialog.getByRole('button', { name: 'Começar' }).click();
  await dialog.getByRole('button', { name: 'Procurar TVs' }).click();
  await dialog.getByRole('button', { name: 'Conectar esta TV' }).click();

  await expect(dialog.getByRole('heading', { name: 'Digite o código da TV' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Mostrar o código na TV' }).click();
  const field = dialog.getByLabel('Código da TV (0-9 e A-F)');
  await expect(field).toBeFocused();
  await expect(dialog.getByRole('button', { name: 'Conectar', exact: true })).toBeDisabled();
  await field.fill('a3-f0 9c');
  await expect(field).toHaveValue('A3F09C');
  await dialog.getByRole('button', { name: 'Conectar', exact: true }).click();

  await expect(dialog.getByRole('heading', { name: 'TV conectada' })).toBeVisible();
  expect(tv.pairBodies()).toEqual([{}, { code: 'A3F09C' }]);
  expect(tv.count('/permission/request')).toBe(0);
});

test('connects a TV the PC did not drive yet: the PC switches to it and pairs it', async ({
  page,
}) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [SAMSUNG, NEIGHBOR] };
  await openAdd(page);
  const dialog = addDialog(page);
  await dialog.getByRole('button', { name: 'Começar' }).click();
  await dialog.getByRole('button', { name: 'Procurar TVs' }).click();
  await dialog.getByRole('radio', { name: /TCL S65/ }).click();
  await expect(dialog).toContainText('pc-da-sala vai passar a controlar esta TV');
  await expectSound(page);
  await dialog.getByRole('button', { name: 'Conectar esta TV' }).click();

  await expect(dialog.getByRole('heading', { name: 'Digite o código da TV' })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Mostrar o código na TV' })).toBeVisible();
  expect(tv.requests.filter((r) => r.path === '/tvs/nearby/select')).toEqual([
    expect.objectContaining({ method: 'POST', body: { agentSlug: 'pc-sala', tvId: 'n2' } }),
  ]);
  expect(tv.requests.filter((r) => r.method === 'POST' && r.path === '/tvs')).toEqual([
    expect.objectContaining({ body: { agentSlug: 'pc-sala', name: 'TCL S65' } }),
  ]);
  await dialog.getByRole('button', { name: 'Mostrar o código na TV' }).click();
  await dialog.getByLabel('Código da TV (0-9 e A-F)').fill('A3F09C');
  await dialog.getByRole('button', { name: 'Conectar', exact: true }).click();
  await expect(dialog.getByRole('heading', { name: 'TV conectada' })).toBeVisible();
});

test('explains a TV that does not answer and asks again on retry', async ({ page }) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [SAMSUNG] };
  tv.permissionAnswer = 'unreachable';
  await openAdd(page);
  const dialog = addDialog(page);
  await dialog.getByRole('button', { name: 'Começar' }).click();
  await dialog.getByRole('button', { name: 'Procurar TVs' }).click();
  await dialog.getByRole('button', { name: 'Conectar esta TV' }).click();

  await expect(dialog.getByRole('alert')).toContainText('A TV não respondeu ao PC');
  tv.permissionAnswer = 'asked';
  await dialog.getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect(dialog.getByRole('button', { name: 'Já apertei Permitir' })).toBeVisible();
  expect(tv.requests.filter((r) => r.method === 'POST' && r.path === '/tvs')).toHaveLength(1);
  expect(tv.count('/permission/request')).toBe(2);
});

test('goes back a step and returns the focus to the TV title when closed', async ({ page }) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [SAMSUNG] };
  await openAdd(page);
  const dialog = addDialog(page);
  await dialog.getByRole('button', { name: 'Começar' }).click();
  await dialog.getByRole('button', { name: 'Procurar TVs' }).click();
  await dialog.getByRole('button', { name: 'Conectar esta TV' }).click();
  await expect(dialog.getByRole('button', { name: 'Já apertei Permitir' })).toBeVisible();

  await dialog.getByRole('button', { name: 'Voltar' }).click();
  await expect(dialog.getByRole('heading', { name: 'TVs encontradas' })).toBeFocused();
  await expect(dialog).toContainText('Passo 4 de 6');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(switcherButton(page)).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'Casa' })).toBeVisible();
});

test('a TV the PC already connected is not offered again', async ({ page }) => {
  tv.nearby['pc-casa'] = { status: 'ok', items: [ANDROID, NEIGHBOR] };
  await openAdd(page);
  const dialog = addDialog(page);
  await dialog.getByRole('button', { name: 'Começar' }).click();
  await dialog.getByRole('radio', { name: /pc-de-casa/ }).click();
  await dialog.getByRole('button', { name: 'Procurar TVs' }).click();
  await expect(dialog.getByRole('radio')).toHaveCount(1);
  await expect(dialog.getByRole('radio', { name: /TCL S65/ })).toBeChecked();

  tv.nearby['pc-casa'] = { status: 'ok', items: [ANDROID] };
  await dialog.getByRole('button', { name: 'Procurar de novo' }).click();
  await expect(
    dialog.getByRole('heading', { name: 'Todas as TVs desta rede já estão conectadas.' }),
  ).toBeFocused();
  await expect(dialog.getByRole('radio')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Procurar de novo' })).toBeVisible();
  await expectSound(page);
});

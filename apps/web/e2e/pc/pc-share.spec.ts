import type { Browser, BrowserContext, Page } from '@playwright/test';
import { GUEST, type IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { mockDevicesApi, storedAgent } from '../devices/devices-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { type PcMock, mockPcApi } from './pc-mock';
import { PcShareHub, mockPcShareApi } from './pc-share-mock';

const ALICE = '00000000-0000-4000-8000-000000000081';
const BRUNO = '00000000-0000-4000-8000-000000000082';
const DESK = { id: '00000000-0000-4000-8000-000000000001', name: 'Mesa', ownerId: ALICE };
const NOTEBOOK = { id: '00000000-0000-4000-8000-000000000002', name: 'Notebook', ownerId: BRUNO };
const SECRET = 'segredo-de-teste-pronto-000000000000';
/** Everything the agent can do, so that what is missing on a screen is missing because of the sharing. */
const CAPABILITIES = [
  'pc.screen.v1',
  'pc.clipboard.v1',
  'pc.clipboard.read.v1',
  'pc.files.v1',
  'pc.power.v2',
  'pc.power.lid.v1',
];

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let hub: PcShareHub;

test.beforeEach(() => {
  hub = new PcShareHub();
  hub.pcs.push(DESK);
  Object.assign(hub.names, { [ALICE]: 'Alice', [BRUNO]: 'Bruno' });
});

/** An account that is not the administrator, signed in, in front of the same server as the others of the test. */
async function account(
  context: BrowserContext,
  page: Page,
  id: string,
  permissions = ['module:pc', 'pc:control', 'pc:screen', 'pc:files'],
): Promise<{ identity: IdentityMock; pc: PcMock }> {
  const identity = await mockIdentityApi(context);
  await mockTvApi(context, identity);
  const pc = await mockPcApi(context, identity);
  await mockPcShareApi(context, identity, pc, hub, id, CAPABILITIES);
  const devices = await mockDevicesApi(context, identity);
  devices.agents.push(
    ...hub.pcs
      .filter((item) => item.ownerId === id)
      .map((item) => storedAgent({ id: item.id, name: item.name })),
  );
  await installFakeEventSource(page);
  identity.guests.push({
    id,
    displayName: hub.names[id],
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions,
  });
  identity.role = 'guest';
  identity.loggedIn = true;
  return { identity, pc };
}

/** The other person, on their own device. */
async function friend(browser: Browser) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    locale: 'pt-BR',
    viewport: { width: 390, height: 664 },
    serviceWorkers: 'block',
  });
  // The tour and the hint of the shortcut open by themselves, and `fixtures` only silences them in the context of the test.
  await context.addInitScript(() => {
    localStorage.setItem('uniover.install-hint.v1.pc', JSON.stringify({ never: true }));
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      const value = read.call(this, key);
      if (value !== null || !String(key).startsWith('uniover.tour.')) return value;
      return JSON.stringify({ startedAt: '2026-01-01', doneAt: '2026-01-01' });
    };
  });
  const page = await context.newPage();
  return { context, page, ...(await account(context, page, BRUNO)) };
}

async function expectSound(page: Page, shot: string) {
  await settle(page);
  await screenshot(page, `test-results/shots/pc-share-${shot}-${test.info().project.name}.png`);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

const title = (page: Page) => page.locator('h1 button.title');
const power = (page: Page) => page.getByRole('button', { name: 'Energia do PC' });
const screenTab = (page: Page) => page.getByRole('link', { name: 'Tela', exact: true });
const reread = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

test('a computer is shared by a link, used by the other person, narrowed and taken back', async ({
  browser,
  context,
  page,
}) => {
  // Two accounts and many screens checked: it does not fit in the default time on WebKit.
  test.slow();
  const { identity } = await account(context, page, ALICE);
  await page.goto('/ajustes/dispositivos');
  await page.getByRole('button', { name: 'Compartilhar Mesa' }).click();
  const sheet = page.getByRole('dialog', { name: 'Compartilhar Mesa' });
  await expect(sheet.getByText('Só você.')).toBeVisible();
  const chosen = sheet.getByRole('switch');
  await expect(chosen).toHaveCount(2);
  for (const option of await chosen.all()) await expect(option).not.toBeChecked();
  await expectSound(page, 'sheet');

  await sheet.getByRole('switch', { name: 'Ver a tela' }).press('Space');
  await sheet.getByRole('button', { name: 'Criar Link' }).click();
  await expect(sheet.getByLabel('Confirme com a sua senha')).toBeFocused();
  await sheet.getByLabel('Confirme com a sua senha').fill(GUEST.password);
  await page.keyboard.press('Enter');
  const field = sheet.getByLabel('Link para compartilhar o PC');
  await expect(field).toHaveValue(/\/pc\/convite#/);
  expect(identity.passwordConfirmations.map((item) => item.action)).toEqual(['devices.pair-self']);
  await expect(sheet.locator('.links li')).toContainText('Controlar, ver a tela');
  expect(hub.links.map((link) => link.scopes)).toEqual([['control', 'screen']]);
  await expectSound(page, 'new-link');

  const link = new URL(await field.inputValue());
  const secret = hub.links[0].secret;
  const other = await friend(browser);
  const seen: string[] = [];
  other.page.on('request', (request) => seen.push(request.url()));
  await other.page.goto(link.pathname + link.hash);
  const accept = other.page.getByRole('button', { name: 'Aceitar o PC' });
  await expect(accept).toBeVisible();
  await expect(other.page).toHaveURL(/\/pc\/convite$/);
  await expect(other.page.getByText('Alice compartilhou Mesa com você.')).toBeVisible();
  await expect(other.page.getByRole('listitem')).toHaveText([
    'Usar o mouse, o teclado e a mídia',
    'Ver a tela',
  ]);
  expect(hub.members.size).toBe(0);
  await expectSound(other.page, 'ask');

  await accept.click();
  await expect(other.page).toHaveURL(/\/pc\/?$/);
  await expect(title(other.page)).toHaveText('Mesa');
  await expect(screenTab(other.page)).toBeVisible();
  await expect(power(other.page)).toHaveCount(0);
  // A text goes to the computer as typing does; what is copied there is only read by its owner, and so are the files.
  await other.page.locator('[data-key="clipboard"]').click();
  const transfer = other.page.getByRole('dialog', { name: 'Área de Transferência' });
  await expect(transfer.getByRole('button', { name: 'Enviar ao PC' })).toBeVisible();
  await expect(transfer.getByRole('button', { name: 'Ler do PC' })).toHaveCount(0);
  await expect(transfer.getByRole('heading', { name: 'Arquivos' })).toHaveCount(0);
  await other.page.keyboard.press('Escape');
  await expect(transfer).toHaveCount(0);
  await expectSound(other.page, 'use');
  // Neither in the path nor in the query: the secret only goes in the body of the request.
  expect(seen.filter((url) => url.split('#')[0].includes(secret))).toEqual([]);
  expect(
    await other.page.evaluate(() => JSON.stringify([sessionStorage, localStorage])),
  ).not.toContain(secret);

  // The owner gives the power and takes the screen, which is open at that moment.
  await screenTab(other.page).click();
  await expect(other.page).toHaveURL(/\/pc\/tela$/);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await page.getByRole('button', { name: 'Compartilhar Mesa' }).click();
  const person = sheet.getByRole('group', { name: 'Bruno' });
  await person.getByRole('switch', { name: 'Desligar e reiniciar' }).click();
  await expect(person.getByRole('switch', { name: 'Desligar e reiniciar' })).toBeChecked();
  await person.getByRole('switch', { name: 'Ver a tela' }).click();
  await expect(person.getByRole('switch', { name: 'Ver a tela' })).not.toBeChecked();
  await expect
    .poll(() => hub.members.get(DESK.id)?.get(BRUNO)?.scopes)
    .toEqual(['control', 'power']);
  await expectSound(page, 'person');

  await reread(other.page);
  await expect(other.page.getByRole('alert')).toContainText(
    'Você não pode mais ver a tela de Mesa.',
  );
  await expect(other.page).toHaveURL(/\/pc\/?$/);
  await expect(screenTab(other.page)).toHaveCount(0);
  await expect(power(other.page)).toBeVisible();
  await expectSound(other.page, 'narrowed');
  await other.page.getByRole('button', { name: 'Entendi' }).click();
  await expect(other.page.getByRole('alert')).toHaveCount(0);

  // Removing asks once, and giving up leaves everything as it was.
  await person.getByRole('button', { name: 'Remover Acesso' }).click();
  await expect(person.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(person.getByRole('button', { name: 'Remover Acesso' })).toBeFocused();
  expect(hub.members.get(DESK.id)?.has(BRUNO)).toBe(true);
  await person.getByRole('button', { name: 'Remover Acesso' }).click();
  await person.getByRole('button', { name: 'Remover Acesso' }).click();
  await expect(person).toHaveCount(0);
  expect(hub.members.get(DESK.id)?.has(BRUNO)).toBe(false);
  await sheet.getByRole('button', { name: 'Ver Histórico' }).click();
  await expect(sheet.locator('app-pc-share-history .ui-row-title')).toHaveText([
    'Pessoa removida do computador: Bruno',
    'Acesso da pessoa ao computador alterado: Bruno',
    'Acesso da pessoa ao computador alterado: Bruno',
    'Pessoa entrou no computador por link',
    'Link do computador criado',
  ]);
  await expectSound(page, 'history');

  await reread(other.page);
  await expect(other.page.getByRole('alert')).toContainText('Seu acesso a Mesa acabou.');
  await expect(other.page.getByRole('heading', { name: 'Nenhum PC Seu Conectado' })).toBeVisible();
  await expectSound(other.page, 'ended');
  await other.context.close();
});

test('a shared computer stands beside the own ones with the name of its owner, and can be left', async ({
  context,
  page,
}) => {
  hub.pcs.push(NOTEBOOK);
  hub.addMember(DESK.id, BRUNO, ['control']);
  const { pc } = await account(context, page, BRUNO);
  await page.goto('/pc');
  await expect(title(page)).toHaveText('Notebook');
  await expect(power(page)).toBeVisible();
  await title(page).click();
  const list = page.getByRole('dialog', { name: 'Seus PCs' });
  await expect(list.getByRole('radio', { name: /Mesa/ })).toContainText('de Alice');
  await expect(list.getByRole('radio', { name: /Notebook/ })).not.toContainText('de ');
  await expectSound(page, 'list');

  await list.getByRole('radio', { name: /Mesa/ }).click();
  await expect(title(page)).toHaveText('Mesa');
  await expect(power(page)).toHaveCount(0);
  await expect(screenTab(page)).toHaveCount(0);
  // The pages of what was not shared do not open by their address either.
  for (const path of ['arquivos', 'tela']) {
    await page.goto(`/pc/${path}`);
    await expect(page).toHaveURL(/\/pc\/?$/);
  }
  await page.goto('/pc/energia');
  await expect(page).toHaveURL(/\/pc\/?$/);
  await expect(title(page)).toHaveText('Mesa');
  await expect(power(page)).toHaveCount(0);
  await expect(page.locator('app-pc-power-window')).toHaveCount(0);
  await page.goto('/pc');
  await expect(title(page)).toHaveText('Mesa');
  expect(pc.requests.filter((r) => /^\/(files|clipboard|power)/.test(r.path))).toEqual([]);

  await title(page).click();
  await list.getByRole('button', { name: 'Deixar de Usar Mesa' }).click();
  const question = page.getByRole('dialog', { name: 'Deixar de usar Mesa?' });
  await expectSound(page, 'leave');
  await question.getByRole('button', { name: 'Deixar de Usar' }).click();
  await expect(title(page)).toHaveText('Notebook');
  await expect(power(page)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(hub.members.get(DESK.id)?.size).toBe(0);
});

test('the link goes through the sign-in and comes back; one that is over says how to get another', async ({
  context,
  page,
}) => {
  const { identity } = await account(context, page, BRUNO);
  identity.loggedIn = false;
  hub.addLink(DESK.id, SECRET, ['control', 'power']);
  await page.goto(`/pc/convite#${SECRET}`);
  await expect(page).toHaveURL(/\/entrar\?next=%2Fpc%2Fconvite$/);
  expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toContain(
    SECRET,
  );
  await page.getByLabel('E-mail').fill(GUEST.email);
  await page.getByLabel('Senha', { exact: true }).fill(GUEST.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await page.getByRole('button', { name: 'Aceitar o PC' }).click();
  await expect(title(page)).toHaveText('Mesa');
  await expect(power(page)).toBeVisible();
  expect(hub.links).toHaveLength(0);

  await page.goto('about:blank');
  await page.goto(`/pc/convite#${SECRET}`);
  await page.getByRole('button', { name: 'Aceitar o PC' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'Este link não vale mais. Peça outro a quem compartilhou.',
  );
  await expectSound(page, 'refused');
});

test('the card of the link does not grow when the question arrives', async ({ context, page }) => {
  await account(context, page, BRUNO);
  let go!: () => void;
  const held = new Promise<void>((resolve) => (go = resolve));
  await context.route('**/api/v1/identity/me', async (route) => {
    await held;
    await route.fallback();
  });
  const about = Buffer.from(
    JSON.stringify({
      pc: 'Computador da Sala',
      owner: 'Alice',
      scopes: ['control', 'screen', 'power'],
    }),
  ).toString('base64url');
  await page.goto(`/pc/convite#${SECRET}.${about}`);
  const card = page.locator('app-auth-layout .card');
  await expect(page.locator('app-pc-join-page .bone').first()).toBeVisible();
  const before = (await card.boundingBox())!.height;
  go();
  await expect(page.getByRole('button', { name: 'Aceitar o PC' })).toBeVisible();
  const after = (await card.boundingBox())!.height;
  expect(Math.abs(after - before)).toBeLessThanOrEqual(2);
});

test('an older server has no sharing to offer', async ({ context, page }) => {
  hub.exists = false;
  await account(context, page, ALICE);
  const asked = page.waitForResponse(/\/pcs\/[^/]+\/share-links$/);
  await page.goto('/ajustes/dispositivos');
  await asked;
  await expect(page.getByRole('button', { name: 'Renomear Mesa' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Compartilhar Mesa' })).toHaveCount(0);
});

test('narrowing and removing ask for no password; giving more does', async ({ context, page }) => {
  hub.addMember(DESK.id, BRUNO, ['control', 'screen']);
  const { identity } = await account(context, page, ALICE);
  await page.goto('/ajustes/dispositivos');
  await page.getByRole('button', { name: 'Compartilhar Mesa' }).click();
  const sheet = page.getByRole('dialog', { name: 'Compartilhar Mesa' });
  const person = sheet.getByRole('group', { name: 'Bruno' });
  const password = sheet.getByLabel('Confirme com a sua senha');
  await person.getByRole('switch', { name: 'Ver a tela' }).click();
  await expect.poll(() => hub.members.get(DESK.id)?.get(BRUNO)?.scopes).toEqual(['control']);
  await expect(password).toHaveCount(0);

  await person.getByRole('switch', { name: 'Desligar e reiniciar' }).click();
  await expect(password).toBeFocused();
  expect(hub.members.get(DESK.id)?.get(BRUNO)?.scopes).toEqual(['control']);
  await sheet.getByRole('button', { name: 'Voltar' }).click();

  await person.getByRole('button', { name: 'Remover Acesso' }).click();
  await person.getByRole('button', { name: 'Remover Acesso' }).click();
  await expect(person).toHaveCount(0);
  expect(identity.passwordConfirmations).toEqual([]);
});

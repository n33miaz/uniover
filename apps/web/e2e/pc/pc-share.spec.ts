import type { BrowserContext, Page } from '@playwright/test';
import { GUEST, type IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { mockDevicesApi, storedAgent } from '../devices/devices-mock';
import { DESK_PC, mockFamilyApi } from '../family/family-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { type PcMock, mockPcApi } from './pc-mock';
import { PcShareHub, mockPcShareApi } from './pc-share-mock';

const ALICE = '00000000-0000-4000-8000-000000000081';
const BRUNO = '00000000-0000-4000-8000-000000000082';
const DESK = { id: DESK_PC, name: 'Mesa', ownerId: ALICE };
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

async function expectSound(page: Page, shot: string) {
  await settle(page);
  await screenshot(page, `test-results/shots/pc-share-${shot}-${test.info().project.name}.png`);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

/** Each of these texts is whole, in one line. */
async function expectOneLine(page: Page, selector: string) {
  const bad = await page.locator(selector).evaluateAll((texts) =>
    texts
      .filter((text) => {
        const range = document.createRange();
        range.selectNodeContents(text);
        const ends = [...range.getClientRects()].map((rect) => Math.round(rect.bottom));
        const cut = text.scrollWidth > text.clientWidth + 1 && text.clientWidth > 0;
        return cut || ends.length === 0 || Math.max(...ends) - Math.min(...ends) > 6;
      })
      .map((text) => text.textContent),
  );
  expect(bad).toEqual([]);
}

const title = (page: Page) => page.locator('h1 button.title');
const power = (page: Page) => page.getByRole('button', { name: 'Energia do PC' });
const screenTab = (page: Page) => page.getByRole('link', { name: 'Tela', exact: true });
const reread = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('online')));

test('"Compartilhar" opens the invite of the family with only that computer chosen', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { identity } = await account(context, page, ALICE);
  await page.goto('/ajustes/dispositivos');
  const share = page.getByRole('link', { name: 'Compartilhar Mesa' });
  await expect(share).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ver Histórico de Mesa' })).toBeVisible();
  await expectOneLine(page, 'app-pc-share .ui-btn');
  await expectSound(page, 'entry');

  const family = await mockFamilyApi(context, identity);
  await share.click();
  await expect(page).toHaveURL(`/familia/convidar?modulo=module:pc&coisa=${DESK.id}`);
  await expect(page.getByRole('switch', { name: 'Mesa' })).toBeChecked();
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(1);
  for (const name of ['Todos os PCs', 'Notebook', 'Ver a tela', 'Desligar']) {
    await expect(page.getByRole('switch', { name })).not.toBeChecked();
  }
  await expectSound(page, 'invite');

  await page.getByRole('radio', { name: 'Convidado' }).check();
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(1);
  await page.getByRole('button', { name: 'Criar Link' }).click();
  await page.getByLabel('Senha', { exact: true }).fill(GUEST.password);
  // Enter submits nothing while the button of the form is still disabled: the password reaches it on the next render.
  await expect(page.getByRole('button', { name: 'Confirmar', exact: true })).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('img', { name: 'QR do convite para a família' })).toBeVisible();
  expect(family.writes.at(-1)).toEqual({
    route: 'POST /invites',
    body: {
      kind: 'guest',
      length: 'day',
      shares: [{ module: 'module:pc', itemId: DESK.id, scopes: ['control'] }],
    },
  });
});

test('the history of a computer still opens, and gives the focus back', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  hub.note(DESK.id, 'pc_share_created', ALICE);
  hub.note(DESK.id, 'pc_share_accepted', BRUNO);
  hub.note(DESK.id, 'pc_member_removed', ALICE, BRUNO);
  await account(context, page, ALICE);
  await page.goto('/ajustes/dispositivos');
  const open = page.getByRole('button', { name: 'Ver Histórico de Mesa' });
  const before = await open.boundingBox();
  await open.click();
  const sheet = page.getByRole('dialog', { name: 'Histórico de Mesa' });
  await expect(sheet).toBeVisible();
  expect(await open.boundingBox()).toEqual(before);
  await expect(sheet.locator('.ui-row-title')).toHaveText([
    'Pessoa removida do computador: Bruno',
    'Pessoa entrou no computador por link',
    'Link do computador criado',
  ]);
  await expectSound(page, 'history');
  await sheet.getByRole('button', { name: 'Fechar' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(open).toBeFocused();
});

test('a computer accepted by an old link is narrowed and taken back while in use', async ({
  context,
  page,
}) => {
  hub.addLink(DESK.id, SECRET, ['control', 'screen']);
  await account(context, page, BRUNO);
  const seen: string[] = [];
  page.on('request', (request) => seen.push(request.url()));
  const about = Buffer.from(
    JSON.stringify({ pc: 'Mesa', owner: 'Alice', scopes: ['control', 'screen'] }),
  ).toString('base64url');
  await page.goto(`/pc/convite#${SECRET}.${about}`);
  const accept = page.getByRole('button', { name: 'Aceitar o PC' });
  await expect(accept).toBeVisible();
  await expect(page).toHaveURL(/\/pc\/convite$/);
  await expect(page.getByText('Alice compartilhou Mesa com você.')).toBeVisible();
  await expect(page.getByRole('listitem')).toHaveText([
    'Usar o mouse, o teclado e a mídia',
    'Ver a tela',
  ]);
  expect(hub.members.size).toBe(0);
  await expectSound(page, 'ask');

  await accept.click();
  await expect(page).toHaveURL(/\/pc\/?$/);
  await expect(title(page)).toHaveText('Mesa');
  await expect(screenTab(page)).toBeVisible();
  await expect(power(page)).toHaveCount(0);
  // A text goes to the computer as typing does; what is copied there is only read by its owner, and so are the files.
  await page.locator('[data-key="clipboard"]').click();
  const transfer = page.getByRole('dialog', { name: 'Área de Transferência' });
  await expect(transfer.getByRole('button', { name: 'Enviar ao PC' })).toBeVisible();
  await expect(transfer.getByRole('button', { name: 'Ler do PC' })).toHaveCount(0);
  await expect(transfer.getByRole('heading', { name: 'Arquivos' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(transfer).toHaveCount(0);
  await expectSound(page, 'use');
  // Neither in the path nor in the query: the secret only goes in the body of the request.
  expect(seen.filter((url) => url.split('#')[0].includes(SECRET))).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify([sessionStorage, localStorage]))).not.toContain(
    SECRET,
  );

  // Its owner gives the power and takes the screen, which is open at that moment.
  await screenTab(page).click();
  await expect(page).toHaveURL(/\/pc\/tela$/);
  hub.addMember(DESK.id, BRUNO, ['control', 'power']);
  await reread(page);
  await expect(page.getByRole('alert')).toContainText('Você não pode mais ver a tela de Mesa.');
  await expect(page).toHaveURL(/\/pc\/?$/);
  await expect(screenTab(page)).toHaveCount(0);
  await expect(power(page)).toBeVisible();
  await expectSound(page, 'narrowed');
  await page.getByRole('button', { name: 'Entendi' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);

  hub.members.get(DESK.id)!.delete(BRUNO);
  await reread(page);
  await expect(page.getByRole('alert')).toContainText('Seu acesso a Mesa acabou.');
  await expect(page.getByRole('heading', { name: 'Nenhum PC Seu Conectado' })).toBeVisible();
  await expectSound(page, 'ended');
});

test('a received computer says whose it is and until when, in whole lines', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const studio = { id: '00000000-0000-4000-8000-000000000003', name: 'Estúdio', ownerId: ALICE };
  hub.pcs.push(NOTEBOOK, studio);
  const end = new Date();
  end.setDate(end.getDate() + 1);
  end.setHours(18, 30, 0, 0);
  hub.addMember(DESK.id, BRUNO, ['control'], end.toISOString());
  hub.addMember(studio.id, BRUNO, ['control']);
  await account(context, page, BRUNO);
  await page.goto('/pc');
  await title(page).click();
  const list = page.getByRole('dialog', { name: 'Seus PCs' });
  const received = (name: RegExp) =>
    list.getByRole('radio', { name }).locator('app-received-from .ui-row-sub > span');
  await expect(received(/Mesa/)).toHaveText(['De Alice', 'Até amanhã, 18h30']);
  await expect(received(/Estúdio/)).toHaveText(['De Alice']);
  await expect(received(/Notebook/)).toHaveCount(0);
  await expectOneLine(page, 'app-pc-options b, app-received-from .ui-row-sub > span');
  await expectSound(page, 'received');

  // Nobody gives what was received: only the own computer is among the devices.
  await page.goto('/ajustes/dispositivos');
  await expect(page.getByRole('link', { name: 'Compartilhar Notebook' })).toBeVisible();
  await expect(page.getByRole('link', { name: /^Compartilhar / })).toHaveCount(1);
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
  await expect(list.getByRole('radio', { name: /Mesa/ })).toContainText('De Alice');
  await expect(list.getByRole('radio', { name: /Notebook/ })).not.toContainText('De ');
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
  await expect(page.getByRole('alert')).toContainText('Este link não vale mais.');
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
  await expect(page.locator('app-family-enter-page .bone').first()).toBeVisible();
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
  await expect(page.getByRole('link', { name: 'Compartilhar Mesa' })).toHaveCount(0);
});

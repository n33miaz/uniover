import { Browser, BrowserContext, Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { MockTv, TvMock, installFakeEventSource, mockTvApi } from './tv-mock';

const ALICE = '00000000-0000-4000-8000-000000000081';
const BRUNO = '00000000-0000-4000-8000-000000000082';
const MINE: MockTv = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'TV da Alice',
  isDefault: false,
  agentSlug: 'pc-alice',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android'],
};

// O Playwright não intercepta o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** Uma conta que não é administradora, com a sessão aberta e o simulador da TV do contexto dela. */
async function account(
  context: BrowserContext,
  page: Page,
  id: string,
  permissions = ['module:tv', 'tv:control'],
): Promise<{ identity: IdentityMock; tv: TvMock }> {
  const identity = await mockIdentityApi(context);
  const tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  identity.guests.push({
    id,
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions,
  });
  identity.role = 'guest';
  identity.loggedIn = true;
  tv.tvs = [{ ...MINE }];
  return { identity, tv };
}

/** A outra pessoa, no aparelho dela, diante do mesmo servidor: as TVs, as pessoas e os links são os do primeiro. */
async function friend(browser: Browser, server: TvMock, permissions?: string[]) {
  const context = await browser.newContext({
    baseURL: test.info().project.use.baseURL,
    locale: 'pt-BR',
    viewport: { width: 390, height: 664 },
    serviceWorkers: 'block',
  });
  // O tour abre sozinho na primeira visita, e `fixtures` só o silencia no contexto do teste.
  await context.addInitScript(() => {
    const read = Storage.prototype.getItem;
    Storage.prototype.getItem = function (key: string) {
      const value = read.call(this, key);
      if (value !== null || !String(key).startsWith('uniover.tour.')) return value;
      return JSON.stringify({ startedAt: '2026-01-01', doneAt: '2026-01-01' });
    };
  });
  const page = await context.newPage();
  const mocks = await account(context, page, BRUNO, permissions);
  mocks.tv.tvs = server.tvs;
  mocks.tv.members = server.members;
  mocks.tv.shareLinks = server.shareLinks;
  return { context, page, ...mocks };
}

async function expectSound(page: Page, shot: string) {
  await settle(page);
  await screenshot(page, `test-results/shots/tv-share-${shot}-${test.info().project.name}.png`);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

test('the owner of a TV shares it with a link that one other account accepts', async ({
  browser,
  context,
  page,
}) => {
  // Duas contas e quatro telas conferidas: no WebKit não cabe no tempo padrão.
  test.slow();
  const { identity, tv } = await account(context, page, ALICE);
  tv.members[MINE.id] = [ALICE];
  tv.names = { [ALICE]: 'Alice', [BRUNO]: 'Bruno' };
  tv.ownPcs = [{ slug: 'pc-alice', name: 'pc-da-alice', online: true }];

  await page.goto('/tv');
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await page.getByRole('button', { name: 'Compartilhar TV' }).click();
  const sheet = page.getByRole('dialog', { name: 'Compartilhar TV' });
  await expect(sheet.getByText('Você', { exact: true })).toBeVisible();
  await expectSound(page, 'sheet');

  await sheet.getByRole('button', { name: 'Criar Link' }).click();
  await expect(sheet.getByLabel('Confirme com a sua senha')).toBeFocused();
  await sheet.getByLabel('Confirme com a sua senha').fill(GUEST.password);
  await sheet.getByRole('button', { name: 'Confirmar' }).click();
  const field = sheet.getByLabel('Link para compartilhar a TV');
  await expect(field).toHaveValue(/\/tv\/convite#/);
  await expect(sheet.locator('.links li')).toHaveCount(1);
  await expectSound(page, 'new-link');
  expect(identity.passwordConfirmations.map((item) => item.action)).toEqual(['devices.pair-self']);

  const link = new URL(await field.inputValue());
  const secret = link.hash.slice(1);
  expect(link.search).toBe('');

  const other = await friend(browser, tv);
  const seen: string[] = [];
  other.page.on('request', (request) => seen.push(request.url()));
  await other.page.goto(`/tv/convite#${secret}`);
  const accept = other.page.getByRole('button', { name: 'Aceitar a TV' });
  await expect(accept).toBeVisible();
  await expect(other.page).toHaveURL(/\/tv\/convite$/);
  await expectSound(other.page, 'ask');
  expect(tv.members[MINE.id]).toEqual([ALICE]);

  await accept.click();
  await expect(other.page).toHaveURL(/\/tv\/?$/);
  await expect(other.page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  // Nem no caminho nem na consulta: o segredo só vai no corpo do pedido.
  expect(seen.filter((url) => url.split('#')[0].includes(secret))).toEqual([]);
  expect(await other.page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(secret);

  // Quem recebeu a TV não é dono dela: não a compartilha. E o link não vale de novo.
  await other.page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await expect(other.page.getByRole('dialog', { name: 'Mais opções' })).toBeVisible();
  await expect(other.page.getByRole('button', { name: 'Compartilhar TV' })).toHaveCount(0);
  await other.page.goto('about:blank');
  await other.page.goto(`/tv/convite#${secret}`);
  await other.page.getByRole('button', { name: 'Aceitar a TV' }).click();
  await expect(other.page.getByRole('alert')).toContainText('Este link não vale mais.');
  await expectSound(other.page, 'refused');
  await other.context.close();

  // O dono vê quem entrou e tira.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await page.getByRole('button', { name: 'Compartilhar TV' }).click();
  const person = sheet.locator('.members li').filter({ hasText: 'Bruno' });
  await person.getByRole('button', { name: 'Remover', exact: true }).click();
  await expect(person).toContainText('Remover o acesso?');
  await person.getByRole('button', { name: 'Remover Acesso' }).click();
  await expect(person).toHaveCount(0);
  expect(tv.members[MINE.id]).toEqual([ALICE]);
});

test('the link survives the sign-in without touching web storage, and a reload asks for it again', async ({
  context,
  page,
}) => {
  const { identity, tv } = await account(context, page, BRUNO);
  identity.loggedIn = false;
  const secret = 'segredo-de-teste-com-entrada-000000000';
  tv.shareLinks.push({
    id: 'link-8',
    tvId: MINE.id,
    secret,
    createdAt: '2026-12-23T10:00:00Z',
    expiresAt: '2026-12-25T10:00:00Z',
  });
  const saved = () => page.evaluate(() => JSON.stringify([sessionStorage, localStorage]));
  const signIn = async () => {
    await expect(page).toHaveURL(/\/entrar\?next=%2Ftv%2Fconvite$/);
    expect(await saved()).not.toContain(secret);
    await page.getByLabel('E-mail').fill(GUEST.email);
    await page.getByLabel('Senha', { exact: true }).fill(GUEST.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  };

  await page.goto(`/tv/convite#${secret}`);
  await expect(page).toHaveURL(/\/entrar/);
  await page.reload();
  await signIn();
  await expect(page.getByRole('alert')).toContainText('Abra o link de novo.');
  expect(tv.shareLinks).toHaveLength(1);

  identity.loggedIn = false;
  await page.goto('about:blank');
  await page.goto(`/tv/convite#${secret}`);
  await signIn();
  await page.getByRole('button', { name: 'Aceitar a TV' }).click();
  await expect(page).toHaveURL(/\/tv\/?$/);
  expect(tv.shareLinks).toHaveLength(0);
  expect(await saved()).not.toContain(secret);
});

test('an account without the TV module is told so, and the link is not spent', async ({
  browser,
  context,
  page,
}) => {
  const { tv } = await account(context, page, ALICE);
  const secret = 'segredo-de-teste-sem-modulo-000000000';
  tv.shareLinks.push({
    id: 'link-9',
    tvId: MINE.id,
    secret,
    createdAt: '2026-12-23T10:00:00Z',
    expiresAt: '2026-12-25T10:00:00Z',
  });
  const other = await friend(browser, tv, ['module:shopping']);
  await other.page.goto(`/tv/convite#${secret}`);
  await other.page.getByRole('button', { name: 'Aceitar a TV' }).click();
  await expect(other.page.getByRole('alert')).toContainText('Sua conta ainda não usa a TV.');
  expect(tv.shareLinks).toHaveLength(1);
  await other.context.close();
});

import { Browser, BrowserContext, Locator, Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectSound as expectFamilySound } from '../family/family-checks';
import { ROOM_TV, mockFamilyApi } from '../family/family-mock';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { MockTv, TvMock, installFakeEventSource, mockTvApi } from './tv-mock';

const ALICE = '00000000-0000-4000-8000-000000000081';
const BRUNO = '00000000-0000-4000-8000-000000000082';
const MINE: MockTv = {
  id: ROOM_TV,
  name: 'TV da Sala',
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
  // Antes do simulador da TV: as rotas da TV são as dele.
  await mockFamilyApi(context, identity);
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

/** Cada texto cabe inteiro na linha dele: nem cortado, nem partido em duas. */
async function expectOneLine(texts: Locator) {
  await expect(texts.first()).toBeVisible();
  const bad = await texts.evaluateAll((items) =>
    items
      .filter((item) => {
        const range = document.createRange();
        range.selectNodeContents(item);
        const tops = [...range.getClientRects()].map((rect) => rect.top);
        // Duas linhas ficam a mais de 6 px uma da outra; dentro de uma só, as caixas diferem em 1.
        return (
          Math.max(...tops) - Math.min(...tops) > 6 ||
          item.scrollWidth > Math.ceil(item.getBoundingClientRect().width) + 1
        );
      })
      .map((item) => item.textContent),
  );
  expect(bad).toEqual([]);
}

async function openMenu(page: Page) {
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'Mais opções' });
  await expect(menu).toBeVisible();
  return menu;
}

test('the owner of a TV shares it by the family, and removes there who came by an old link', async ({
  browser,
  context,
  page,
}) => {
  // Duas contas e quatro telas conferidas: no WebKit não cabe no tempo padrão.
  test.slow();
  await page.setViewportSize({ width: 360, height: 740 });
  const { identity, tv } = await account(context, page, ALICE);
  tv.tvs![0].isOwner = true;
  tv.members[MINE.id] = [ALICE];
  tv.names = { [ALICE]: 'Alice', [BRUNO]: 'Bruno' };
  tv.ownPcs = [{ slug: 'pc-alice', name: 'pc-da-alice', online: true }];

  await page.goto('/tv');
  const share = (await openMenu(page)).getByRole('link', { name: 'Compartilhar TV' });
  await expectOneLine(share.locator('.ui-row-title'));
  await expectSound(page, 'menu');
  await share.click();
  await expect(page).toHaveURL(/\/familia\/convidar\?/);
  await expect(page.getByRole('switch', { name: 'TV da Sala' })).toBeChecked();
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(1);
  await expectFamilySound(page);

  const secret = 'segredo-de-teste-de-antes-000000000000';
  tv.shareLinks.push({ id: 'link-7', tvId: MINE.id, secret });
  const other = await friend(browser, tv);
  other.tv.tvs = [{ ...MINE, isOwner: false }];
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
  await expect(
    (await openMenu(other.page)).getByRole('link', { name: 'Compartilhar TV' }),
  ).toHaveCount(0);
  await other.page.goto('about:blank');
  await other.page.goto(`/tv/convite#${secret}`);
  await other.page.getByRole('button', { name: 'Aceitar a TV' }).click();
  await expect(other.page.getByRole('alert')).toContainText('Este link não vale mais.');
  await expectSound(other.page, 'refused');
  await other.context.close();

  // O dono vê em "De antes" quem entrou, e tira.
  identity.stepUpValid = true;
  await page.goto('/familia');
  const person = page.getByRole('listitem').filter({ hasText: 'Bruno' });
  await expect(person).toContainText('TV da Sala');
  await person.getByRole('button', { name: 'Remover' }).click();
  await person.getByRole('button', { name: 'Remover' }).click();
  await expect(person).toHaveCount(0);
  expect(tv.members[MINE.id]).toEqual([ALICE]);
});

test('a TV received from another person says whose it is and until when, with no text broken', async ({
  context,
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const { tv } = await account(context, page, BRUNO);
  const until = new Date();
  until.setDate(until.getDate() + 1);
  until.setHours(23, 59, 0, 0);
  const received = { ...MINE, isOwner: false, sharedBy: 'Alice' };
  tv.tvs = [
    { ...received, until: until.toISOString() },
    { ...received, id: MINE.id.replace(/.$/, '9'), name: 'TV do Quarto', kind: 'samsung' },
  ];
  tv.members = Object.fromEntries(tv.tvs.map(({ id }) => [id, [BRUNO]]));
  await page.goto('/tv');

  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    const menu = await openMenu(page);
    await expect(menu.locator('app-received-from')).toHaveText(/De Alice\s+Até amanhã, 23h59/);
    await expect(menu.getByText('Compartilhar TV')).toHaveCount(0);
    await expectOneLine(menu.locator('.ui-row-title, app-received-from .ui-row-sub > span'));
    await expectSound(page, `received-menu-${colorScheme}`);
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();

    await page.locator('.tv > header.head h1 button').click();
    const list = page.getByRole('dialog', { name: 'Escolher a TV' });
    await expect(list.locator('app-received-from')).toHaveText([/^\s*De Alice\s*$/]);
    // Until when, for the TV in use, is in the area its row opens.
    await list.locator('[aria-current="true"]').click();
    await expect(list.locator('.about app-received-from')).toHaveText(
      /De Alice\s+Até amanhã, 23h59/,
    );
    await expectOneLine(list.locator('.ui-row-title, app-received-from .ui-row-sub > span'));
    await expectSound(page, `received-list-${colorScheme}`);
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
  }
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
  });
  const other = await friend(browser, tv, ['module:shopping']);
  await other.page.goto(`/tv/convite#${secret}`);
  await other.page.getByRole('button', { name: 'Aceitar a TV' }).click();
  await expect(other.page.getByRole('alert')).toContainText('Sua conta ainda não usa a TV.');
  expect(tv.shareLinks).toHaveLength(1);
  await other.context.close();
});

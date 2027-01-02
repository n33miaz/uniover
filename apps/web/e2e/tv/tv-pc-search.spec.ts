import { join } from 'node:path';
import { BrowserContext, Page, TestInfo } from '@playwright/test';
import { IdentityMock, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle } from '../screens/screen-helpers';
import { MockTv, TvMock, installFakeEventSource, mockTvApi } from './tv-mock';
import { TV_LIST_URL } from '../tv-list-url';

// The API is played by routes of Playwright, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

/** Folder for the pictures of each state; without it none is taken. */
const SHOTS = process.env['TV_PC_SEARCH_SHOTS'];
const GUEST_ID = '00000000-0000-4000-8000-000000000091';

const CASA: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Casa',
  isDefault: true,
  agentSlug: 'pc-teste',
  kind: 'android',
  online: true,
  capabilities: ['tv.adb', 'tv.text.v1'],
};
/** A TV without a PC, as the server lists it. */
const VARANDA = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Varanda',
  isDefault: false,
  agentSlug: null,
  kind: 'android',
  online: false,
  capabilities: [],
  isOwner: true,
  appOnly: true,
};
const PC = { slug: 'pc-sala', name: 'Notebook da Sala', online: true };
const found = (id: string, controlled = false) => ({
  id,
  kind: 'android',
  name: 'TV encontrada',
  controlled,
});
/** The page asks for the PC of the TV of the test. */
const OPEN = { path: `/tvs/${VARANDA.id}/open`, body: {} };

let identity: IdentityMock;
let tv: TvMock;
let listed: object[];
let pcs: object[];
/** Path of every request to the TV API, by method. */
let reads: string[];
let writes: string[];
/** The requests to open a TV through its PC, apart from `writes`: the ones sent and the ones expected. */
let opens: object[];
let expectedOpens: object[];
/** How the API answers them; by default there is no way by this route, and the page looks for the TV. */
let openAnswer: object;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  tv.tvs = [{ ...CASA }];
  listed = [CASA, VARANDA];
  pcs = [PC];
  reads = [];
  writes = [];
  opens = [];
  expectedOpens = [OPEN];
  openAnswer = { status: 'unlinked', tvId: null, pc: null, inUseTv: null };
  context.on('request', (request) => {
    const { pathname } = new URL(request.url());
    if (!pathname.startsWith('/api/v1/tv/')) return;
    const path = pathname.replace('/api/v1/tv', '');
    if (request.method() === 'POST' && /^\/tvs\/[^/]+\/open$/.test(path)) {
      opens.push({ path, body: request.postDataJSON() });
    } else (request.method() === 'GET' ? reads : writes).push(path);
  });
  await context.route('**/api/v1/tv/tvs/*/open', (route) => route.fulfill({ json: openAnswer }));
  await context.route(TV_LIST_URL, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { items: listed } })
      : route.fallback(),
  );
  await context.route(/\/api\/v1\/tv\/config(\/agent)?$/, (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ json: { agents: pcs } })
      : route.fallback(),
  );
  await installFakeEventSource(page);
  identity.loggedIn = true;
});

const search = (page: Page) => page.locator('app-tv-pc-search');
const line = (page: Page) => search(page).getByRole('status');
const act = (page: Page) => search(page).getByRole('button');
const updateLink = (page: Page) =>
  search(page).getByRole('link', { name: 'Atualizar o PC', exact: true });
const addDialog = (page: Page) => page.getByRole('dialog', { name: 'Conectar nova TV' });
const readsOf = (path: string) => reads.filter((read) => read === path).length;

/** Opens the page on the TV without a PC, as an earlier visit left it. */
async function openVaranda(context: BrowserContext, page: Page, account: string = OWNER_ID) {
  await context.addInitScript(
    ({ key, value }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
    },
    {
      key: `uniover.tv.selected.${account}`,
      value: JSON.stringify({ id: VARANDA.id, isDefault: false, appOnly: true }),
    },
  );
  // The size of the pictures, set before the page loads: WebKit does not repaint all of a page resized later.
  if (SHOTS) await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/tv');
  await expect(page.getByRole('heading', { name: 'Só pelo app Android' })).toBeVisible();
}

async function picture(page: Page, info: TestInfo, state: string) {
  if (!SHOTS) return;
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme });
    await settle(page);
    await screenshot(page, join(SHOTS, `${state}-${colorScheme}-${info.project.name}.png`));
  }
  await page.emulateMedia({ colorScheme: null });
}

/** Nothing was sent but the expected requests to open the TV. */
function expectSent() {
  expect(opens).toEqual(expectedOpens);
  expect(writes).toEqual([]);
}

/** What holds in every state: the line, the buttons, nothing else sent, and a page that fits and reads well. */
async function expectState(
  page: Page,
  info: TestInfo,
  state: string,
  text: string,
  ...buttons: string[]
) {
  await expect(line(page)).toHaveText(text);
  await expect(act(page)).toHaveText(buttons);
  await settle(page);
  for (const name of buttons) {
    const button = search(page).getByRole('button', { name, exact: true });
    // Whole on the screen and on top of everything, the bottom bar included.
    await expect(button).toBeInViewport({ ratio: 1 });
    await button.click({ trial: true });
  }
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
  await picture(page, info, state);
  expectSent();
}

/** "Tentar de Novo" asks `path` again. */
async function expectSearchAgain(page: Page, path: string) {
  const before = readsOf(path);
  await act(page).click();
  await expect.poll(() => readsOf(path)).toBeGreaterThan(before);
  await expect(act(page)).toHaveText('Tentar de Novo');
  expectSent();
}

test('one calm line while the PC looks', async ({ context, page }, info) => {
  let release: () => void = () => undefined;
  tv.nearbyGate = new Promise((done) => (release = done));
  await openVaranda(context, page);
  await expect.poll(() => readsOf('/tvs/nearby')).toBe(1);
  await expectState(page, info, 'looking', 'Procurando esta TV pelo PC…');
  release();
  await expect(act(page)).toHaveText('Tentar de Novo');
});

test('the explanation above stays in place when the answer comes', async ({ context, page }) => {
  let release: () => void = () => undefined;
  tv.nearbyGate = new Promise((done) => (release = done));
  await openVaranda(context, page);
  await expect(line(page)).toHaveText('Procurando esta TV pelo PC…');
  const title = page.getByRole('heading', { name: 'Só pelo app Android' });
  await settle(page);
  const before = (await title.boundingBox())!.y;
  release();
  await expect(act(page)).toBeVisible();
  await settle(page);
  expect((await title.boundingBox())!.y).toBeCloseTo(before, 0);
  expectSent();
});

test('names the PC that did not find the TV', async ({ context, page }, info) => {
  await openVaranda(context, page);
  await expectState(
    page,
    info,
    'not-found',
    'O PC Notebook da Sala não encontrou esta TV na rede dele.',
    'Tentar de Novo',
  );
  await expectSearchAgain(page, '/tvs/nearby');
});

test('says that the PC did not answer', async ({ context, page }, info) => {
  tv.nearby[PC.slug] = { status: 'failed', items: [] };
  await openVaranda(context, page);
  await expectState(
    page,
    info,
    'silent',
    'O PC Notebook da Sala não respondeu à procura.',
    'Tentar de Novo',
  );
  await expectSearchAgain(page, '/tvs/nearby');
});

test('says that the program of the PC is too old', async ({ context, page }, info) => {
  tv.nearby[PC.slug] = { status: 'unsupported', items: [] };
  await openVaranda(context, page);
  await expectState(
    page,
    info,
    'old-program',
    'O PC precisa de atualização. Atualize o UniOver nele e tente de novo.',
    'Tentar de Novo',
  );
  await expect(updateLink(page)).toBeInViewport({ ratio: 1 });
  await expectSearchAgain(page, '/tvs/nearby');
});

test('asks for a PC to be turned on when none is', async ({ context, page }, info) => {
  pcs = [{ ...PC, online: false }];
  await openVaranda(context, page);
  await expectState(
    page,
    info,
    'no-pc-on',
    'Para usar daqui, ligue o PC Notebook da Sala na mesma rede da TV.',
    'Tentar de Novo',
  );
  await expectSearchAgain(page, '/config/agent');
  expect(readsOf('/tvs/nearby')).toBe(0);
});

test('a shared PC in use is not asked to look', async ({ context, page }, info) => {
  identity.guests.push({
    id: GUEST_ID,
    displayName: 'Convidada de Teste',
    email: 'convidada@example.com',
    password: 'senha-de-teste-123',
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
    permissions: ['module:tv', 'tv:control'],
  });
  identity.role = 'guest';
  tv.members[CASA.id] = [GUEST_ID];
  listed = [CASA, { ...VARANDA, isOwner: false }];
  pcs = [{ ...PC, shared: true, inUse: true }];
  // Only the owner of the TV may bring its PC.
  expectedOpens = [];
  await openVaranda(context, page, GUEST_ID);
  await expectState(
    page,
    info,
    'shared-in-use',
    'O PC compartilhado com você já controla outra TV.',
    'Tentar de Novo',
  );
  await expectSearchAgain(page, '/config/agent');
  expect(readsOf('/tvs/nearby')).toBe(0);
});

test('says when the list of PCs did not come', async ({ context, page }, info) => {
  await context.route(/\/api\/v1\/tv\/config\/agent$/, (route) => route.fulfill({ status: 500 }));
  await openVaranda(context, page);
  await expectState(
    page,
    info,
    'no-list',
    'Não deu para procurar. Veja a internet deste aparelho.',
    'Tentar de Novo',
  );
  await expectSearchAgain(page, '/config/agent');
});

for (const { state, items, text } of [
  {
    state: 'one',
    items: [found('a')],
    text: 'O PC Notebook da Sala vê uma TV deste tipo na rede dele. Confirme se é esta.',
  },
  {
    state: 'several',
    items: [found('a'), found('b'), found('c')],
    text: 'O PC Notebook da Sala vê 3 TVs deste tipo na rede dele. Escolha qual é esta.',
  },
]) {
  test(`${state} of the same kind: the person says which it is`, async ({
    context,
    page,
  }, info) => {
    tv.nearby[PC.slug] = { status: 'ok', items };
    await openVaranda(context, page);
    await expectState(page, info, state, text, 'Escolher a TV');
    await act(page).click();
    await expect(addDialog(page)).toBeVisible();
    expectSent();
  });
}

for (const { state, takesPermission, text } of [
  {
    state: 'old-pc',
    takesPermission: false,
    text: 'Atualize o UniOver no PC Notebook da Sala para ele receber a permissão da TV.',
  },
  {
    state: 'no-permission',
    takesPermission: true,
    text: 'Falta a permissão da TV no PC Notebook da Sala. Abra esta TV no app do celular ou escolha a TV aqui.',
  },
]) {
  test(`${state}: a Samsung TV says the one thing that is missing`, async ({
    context,
    page,
  }, info) => {
    listed = [CASA, { ...VARANDA, kind: 'samsung' }];
    pcs = [{ ...PC, takesPermission }];
    tv.nearby[PC.slug] = { status: 'ok', items: [{ ...found('a'), kind: 'samsung' }] };
    await openVaranda(context, page);
    await expectState(page, info, state, text, 'Escolher a TV');
    for (const colorScheme of ['light', 'dark'] as const) {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      for (const width of [360, 768, 1280]) {
        await page.setViewportSize({ width, height: 800 });
        await settle(page);
        await expectNoHorizontalScroll(page);
        await expectNoA11yViolations(page);
        await expect(act(page)).toBeInViewport({ ratio: 1 });
        if (SHOTS) {
          const name = `${state}-${width}-${colorScheme}-${info.project.name}.png`;
          await screenshot(page, join(SHOTS, name));
        }
      }
    }
    if (takesPermission) {
      await expect(updateLink(page)).toHaveCount(0);
      await act(page).click();
      await expect(addDialog(page)).toBeVisible();
    } else {
      await updateLink(page).click();
      await expect(page).toHaveURL(/\/ajustes\/dispositivos$/);
    }
    expect(opens).toEqual(expectedOpens);
  });
}

test('leads to the TV the PC already controls, with no second record', async ({
  context,
  page,
}, info) => {
  const controlled = { ...CASA, agentSlug: PC.slug };
  tv.tvs = [controlled];
  listed = [controlled, VARANDA];
  tv.nearby[PC.slug] = { status: 'ok', items: [found('a', true)] };
  await openVaranda(context, page);
  await expectState(
    page,
    info,
    'controls',
    'O PC Notebook da Sala já controla uma TV deste tipo. Se for esta mesma, use Casa.',
    'Abrir Esta TV',
  );
  await act(page).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Casa' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await expect(search(page)).toHaveCount(0);
  await expect(addDialog(page)).toHaveCount(0);
  expect(opens).toEqual(expectedOpens);
  expect(writes.filter((path) => path.startsWith('/tvs'))).toEqual([]);
});

test.describe('the PC is on a TV that somebody uses', () => {
  const ABSENT = 'O PC Notebook da Sala não encontrou esta TV agora. A TV pode estar desligada.';

  test.beforeEach(async ({ context, page }, info) => {
    openAnswer = { status: 'in_use', tvId: null, pc: null, inUseTv: 'Sala' };
    await openVaranda(context, page);
    await expectState(
      page,
      info,
      'in-use',
      'Outra pessoa está usando a TV Sala por este PC.',
      'Usar Mesmo Assim',
      'Deixar Como Está',
    );
  });

  test('takes the PC only after the person says so', async ({ page }) => {
    openAnswer = { status: 'not_found', tvId: null, pc: PC.name, inUseTv: null };
    await search(page).getByRole('button', { name: 'Usar Mesmo Assim', exact: true }).click();
    await expect(line(page)).toHaveText(ABSENT);
    expectedOpens.push({ ...OPEN, body: { evenIfInUse: true } });
    expectSent();
    expect(readsOf('/tvs/nearby')).toBe(0);
  });

  test('leaves the PC where it is', async ({ page }, info) => {
    await search(page).getByRole('button', { name: 'Deixar Como Está', exact: true }).click();
    await expectState(page, info, 'left', 'O PC desta TV está em outra TV agora.', 'Trazer o PC');
    expect(readsOf('/tvs/nearby')).toBe(0);
  });
});

for (const { status, pc, text } of [
  {
    status: 'not_found',
    pc: PC.name,
    text: 'O PC Notebook da Sala não encontrou esta TV agora. A TV pode estar desligada.',
  },
  { status: 'failed', pc: null, text: 'Não deu para abrir esta TV pelo PC agora.' },
]) {
  test(`${status}: the person asks for the PC again`, async ({ context, page }, info) => {
    openAnswer = { status, tvId: null, pc, inUseTv: null };
    await openVaranda(context, page);
    await expectState(page, info, `open-${status}`, text, 'Tentar de Novo');
    await act(page).click();
    await expect.poll(() => opens.length).toBe(2);
    expectedOpens.push(OPEN);
    await expectState(page, info, `open-${status}-again`, text, 'Tentar de Novo');
    expect(readsOf('/tvs/nearby')).toBe(0);
  });
}

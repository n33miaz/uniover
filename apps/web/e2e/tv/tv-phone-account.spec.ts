import { BrowserContext, Page } from '@playwright/test';
import { IdentityMock, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { afterFrames, expectNoA11yViolations } from '../screens/screen-helpers';
import {
  HOT_STATE,
  MockTv,
  TvMock,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';
import { TV_LIST_URL } from '../tv-list-url';

// The API is played by routes of Playwright, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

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
const SALA = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Sala',
  isDefault: false,
  agentSlug: null,
  kind: 'android',
  online: false,
  capabilities: [],
  isOwner: true,
  appOnly: true,
};
const HASH = 'ab'.repeat(32);
interface PluginBag {
  UniOverTv: { discover: () => Promise<{ tvs: object[] }> };
}

/** The plugin of the app: it finds one TV, pairs by code and keeps every key in `window.tvKeys`. */
async function installApp(context: BrowserContext, links: Record<string, string | null>) {
  await context.addInitScript(
    ({ account, stored, hash }) => {
      const key = `uniover.tv.phone.${account}`;
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify(stored));
      const status = {
        reachable: true,
        needsPairing: false,
        needsPermission: false,
        power: 'on',
        app: null,
        volume: 22,
      };
      const native = { id: 'n1', family: 'android', name: 'Sala' };
      const paired = new Set(Object.keys(JSON.parse(localStorage.getItem(key)!)));
      const keys: string[] = [];
      const UniOverTv = {
        info: async () => ({
          version: 2,
          needsPermission: false,
          families: [{ id: 'android', features: ['key', 'text', 'launch', 'powerOff', 'wake'] }],
        }),
        list: async () => ({
          tvs: [...paired].map((id) => ({ ...status, reachable: false, ...native, id })),
        }),
        accountHash: async () => ({ hash }),
        discover: async () => ({ tvs: [{ ...native, id: 'f1' }] }),
        pairStart: async () => ({ method: 'code' }),
        pairFinish: async () => {
          paired.add('n1');
          return { tv: native };
        },
        pairCancel: async () => ({}),
        wake: async () => status,
        key: async ({ key: name }: { key: string }) => {
          keys.push(name);
          return {};
        },
        forget: async () => ({}),
        addListener: () => ({ remove: () => undefined }),
      };
      Object.assign(window, { tvKeys: keys, Capacitor: { Plugins: { UniOverTv } } });
    },
    { account: OWNER_ID, stored: links, hash: HASH },
  );
}

let identity: IdentityMock;
let tv: TvMock;
/** The body of each request to put a TV in the account. */
let registered: unknown[];
let listed: object[];

test.beforeEach(async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app is an Android WebView');
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  tv.tvs = [CASA];
  registered = [];
  listed = [CASA];
  await context.route(TV_LIST_URL, async (route) => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { items: listed } });
    const body = route.request().postDataJSON() as { separate?: boolean };
    registered.push(body);
    if (listed.includes(SALA) && !body.separate) {
      return route.fulfill({
        status: 409,
        contentType: 'application/problem+json',
        body: JSON.stringify({
          type: 'https://uniover.app/problems/tv-already-registered',
          status: 409,
          tvId: SALA.id,
        }),
      });
    }
    listed.push(SALA);
    return route.fulfill({ json: SALA });
  });
  await installFakeEventSource(page);
  identity.loggedIn = true;
});

const keysOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { tvKeys: string[] }).tvKeys);
const okButton = (page: Page) => page.getByRole('button', { name: 'OK', exact: true });
const linkOf = (page: Page) =>
  page.evaluate(
    (account) => JSON.parse(localStorage.getItem(`uniover.tv.phone.${account}`)!) as object,
    OWNER_ID,
  );
/** The TV in use, as an earlier visit left it. */
const choose = (context: BrowserContext, stored: object) =>
  context.addInitScript(
    ({ key, value }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
    },
    { key: `uniover.tv.selected.${OWNER_ID}`, value: JSON.stringify(stored) },
  );

test('a TV only of the phone enters the account once and the remote goes on', async ({
  context,
  page,
}) => {
  await installApp(context, { n1: null });
  await choose(context, { id: 'phone:n1', isDefault: false });
  await page.goto('/tv');
  await expect.poll(() => linkOf(page)).toEqual({ n1: SALA.id });
  expect(registered).toEqual([{ name: 'Sala', family: 'android', deviceHash: HASH }]);
  await expect(okButton(page)).toBeEnabled();
  await okButton(page).click();
  await expect.poll(() => keysOf(page)).toEqual(['OK']);
  expect(tv.keysSent()).toHaveLength(0);

  await page.reload();
  await expect(okButton(page)).toBeEnabled();
  await okButton(page).click();
  await expect.poll(() => keysOf(page)).toEqual(['OK']);
  expect(registered).toHaveLength(1);
  expect(tv.keysSent()).toHaveLength(0);
});

test('a TV the account already has is asked about once, by its name', async ({ context, page }) => {
  listed.push(SALA);
  await installApp(context, { n1: null });
  await choose(context, { id: 'phone:n1', isDefault: false });
  await page.goto('/tv');
  const sheet = page.getByRole('dialog', { name: 'É a mesma TV?' });
  await expect(sheet).toContainText('Sala');
  await expectNoHorizontalScroll(page);
  await sheet.getByRole('button', { name: 'Sim, É a Mesma' }).click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => linkOf(page)).toEqual({ n1: SALA.id });
  expect(registered).toHaveLength(1);
  await okButton(page).click();
  await expect.poll(() => keysOf(page)).toEqual(['OK']);
});

test('another phone of the account pairs with the TV, with no second record', async ({
  context,
  page,
}) => {
  listed.push(SALA);
  await installApp(context, {});
  await choose(context, { id: SALA.id, isDefault: false, appOnly: true });
  await page.goto('/tv');
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'Parear este celular' }).click();
  const sheet = page.getByRole('dialog', { name: 'Parear este celular' });
  await sheet.getByRole('button', { name: 'Procurar a TV' }).click();
  await sheet.getByRole('textbox').fill('A3F09C');
  await expect(sheet).toContainText('TV pareada');
  await sheet.getByRole('button', { name: 'Pronto' }).click();
  await okButton(page).click();
  await expect.poll(() => keysOf(page)).toEqual(['OK']);
  expect(await linkOf(page)).toEqual({ n1: SALA.id });
  expect(registered).toHaveLength(0);
  expect(tv.keysSent()).toHaveLength(0);
});

test('in a browser the TV says where it works and nothing is sent to it', async ({
  context,
  page,
}) => {
  listed.push(SALA);
  await choose(context, { id: SALA.id, isDefault: false, appOnly: true });
  await page.goto('/tv');
  await expect(page.getByRole('heading', { name: 'Só pelo app Android' })).toBeVisible();
  await expect(page.locator('.empty p')).toHaveText(
    'Esta TV funciona só pelo app Android, num celular na mesma rede que ela.',
  );
  await expect(page.locator('.empty').getByRole('link', { name: 'Baixar o app' })).toHaveAttribute(
    'href',
    '/instalar',
  );
  await expect(okButton(page)).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  expect(tv.requests.filter((request) => request.method !== 'GET')).toEqual([]);
});

test('the owner of a TV without a computer has the way to share it', async ({ context, page }) => {
  listed.push(SALA);
  await choose(context, { id: SALA.id, isDefault: false, appOnly: true });
  await page.goto('/tv');
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await expect(page.getByRole('link', { name: 'Compartilhar TV' })).toHaveAttribute(
    'href',
    `/familia/convidar?modulo=module:tv&coisa=${SALA.id}`,
  );
  await expectNoHorizontalScroll(page);
});

test('who accepts a TV without a computer pairs this phone with it in one tap', async ({
  context,
  page,
}) => {
  await installApp(context, {});
  await context.route('**/api/v1/tv/share-links/accept', (route) => {
    listed.push({ ...SALA, isOwner: false });
    return route.fulfill({ json: { tvId: SALA.id, name: SALA.name } });
  });
  await page.goto('/tv/convite#segredo-de-teste-sem-computador-00000');
  await page.getByRole('button', { name: 'Aceitar a TV' }).click();
  await page.getByRole('button', { name: 'Parear este celular' }).click();
  await expect(page.getByRole('dialog', { name: 'Parear este celular' })).toBeVisible();
  expect(registered).toHaveLength(0);
});

test('the guide of an account with no TV connects one without a computer', async ({
  context,
  page,
}) => {
  listed = [];
  tv.state = { ...HOT_STATE, agentOnline: false, connection: 'disconnected', volume: null };
  tv.wakeFailure = { status: 503, kind: 'agent-not-configured' };
  await installApp(context, {});
  await page.goto('/tv/configurar');
  await expect(page.getByRole('heading', { name: 'Conecte pelo Celular' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'Conectar nova TV', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Conectar nova TV' });
  await expect(sheet.getByRole('button', { name: 'Procurar por: Este celular' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Sala', exact: true }).click();
  await sheet.getByLabel('Código da TV (0-9 e A-F)').fill('A3F09C');
  await sheet.getByRole('button', { name: 'Abrir o controle' }).click();
  await expect(page).toHaveURL(/\/tv\/?$/);
  await expect(okButton(page)).toBeEnabled();
  await okButton(page).click();
  await expect.poll(() => keysOf(page)).toEqual(['OK']);
  await expect.poll(() => linkOf(page)).toEqual({ n1: SALA.id });
  expect(tv.keysSent()).toHaveLength(0);
});

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [320, 390]) {
    const setupLook = async (page: Page) => {
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    };
    const capture = async (page: Page, phase: string) => {
      await afterFrames(page);
      await expectNoHorizontalScroll(page);
      if (process.env['TV_PAIR_SCREENSHOTS']) {
        await page.screenshot({
          path: `${process.env['TV_PAIR_SCREENSHOTS']}/${width}-${colorScheme}-${phase}.jpg`,
          type: 'jpeg',
          quality: 88,
        });
      }
    };

    test(`the same-TV question fits at ${width}px in ${colorScheme}`, async ({ page, context }) => {
      await setupLook(page);
      listed.push(SALA);
      await installApp(context, { n1: null });
      await choose(context, { id: 'phone:n1', isDefault: false });
      await page.goto('/tv');
      const sheet = page.getByRole('dialog', { name: 'É a mesma TV?' });
      await expect(sheet.getByRole('button', { name: 'Sim, É a Mesma' })).toBeVisible({
        timeout: 15_000,
      });
      await capture(page, 'same-question');
      const lines = await sheet.locator('.footer button').evaluateAll((buttons) =>
        buttons.map((button) => {
          const text = document.createRange();
          text.selectNodeContents(button);
          return new Set([...text.getClientRects()].map((line) => Math.round(line.top))).size;
        }),
      );
      expect(lines).toEqual([1, 1]);
    });

    test(`the account question fits at ${width}px in ${colorScheme}`, async ({ page, context }) => {
      await setupLook(page);
      await installApp(context, {});
      await page.goto('/tv');
      await waitForTvStream(page, tv);
      await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
      await page
        .getByRole('dialog', { name: 'Mais opções' })
        .getByRole('button', { name: 'Conectar nova TV', exact: true })
        .click();
      const add = page.getByRole('dialog', { name: 'Conectar nova TV' });
      await add.getByRole('button', { name: 'Sala', exact: true }).click();
      await add.getByLabel('Código da TV (0-9 e A-F)').fill('A3F09C');
      await add.getByRole('button', { name: 'Abrir o controle' }).click();
      const sheet = page.getByRole('dialog', { name: 'Esta TV já está na sua conta?' });
      await expect(sheet.getByRole('button', { name: 'Casa' })).toBeVisible();
      await capture(page, 'account-question');
    });
  }
}

test('an account with no TV and no computer connects one from the empty screen', async ({
  context,
  page,
}) => {
  listed = [];
  tv.state = { ...HOT_STATE, agentOnline: false, connection: 'disconnected', volume: null };
  tv.wakeFailure = { status: 503, kind: 'agent-not-configured' };
  await context.route('**/api/v1/devices/agents', (route) => route.fulfill({ json: [] }));
  await installApp(context, {});
  await context.addInitScript(() => {
    const { UniOverTv } = (window as unknown as { Capacitor: { Plugins: PluginBag } }).Capacitor
      .Plugins;
    const found = UniOverTv.discover;
    let searches = 0;
    UniOverTv.discover = async () => (searches++ === 0 ? { tvs: [] } : found());
  });
  await page.goto('/tv');
  await page.getByRole('button', { name: 'Conectar nova TV', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'Conectar nova TV' });
  await expect(sheet.getByRole('heading', { name: 'Nenhuma TV encontrada' })).toBeFocused();
  await expect(sheet.locator('.tips li')).toHaveText(['Ligue a TV', 'Mesmo Wi-Fi']);
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
  await sheet.getByRole('button', { name: 'Procurar de novo' }).click();
  await expect(sheet.getByRole('button', { name: 'Sala', exact: true })).toBeVisible();
});

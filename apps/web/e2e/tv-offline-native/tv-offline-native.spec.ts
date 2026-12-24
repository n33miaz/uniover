import { BrowserContext, Page } from '@playwright/test';
import { IdentityMock, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, test, waitForServiceWorkerControl } from '../fixtures';
import { MockTv, TvMock, installFakeEventSource, mockTvApi } from '../tv/tv-mock';

/** The TV of the account that this phone also paired, as `n1`. */
const TV: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Sala',
  isDefault: true,
  agentSlug: 'pc-teste',
  kind: 'android',
  online: true,
  capabilities: ['tv.adb', 'tv.text.v1'],
};
const OTHER: MockTv = {
  ...TV,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Quarto',
  isDefault: false,
};

/** The plugin of the app, in the page: one paired TV that answers, and every key it receives in `window.tvKeys`. */
async function installFakeTvPlugin(context: BrowserContext, links: Record<string, string | null>) {
  await context.addInitScript(
    ({ account, stored }) => {
      localStorage.setItem(`uniover.tv.phone.${account}`, JSON.stringify(stored));
      const status = {
        reachable: true,
        needsPairing: false,
        needsPermission: false,
        power: 'on',
        app: null,
        volume: 22,
      };
      const keys: string[] = [];
      const UniOverTv = {
        info: async () => ({
          version: 1,
          needsPermission: false,
          families: [{ id: 'android', features: ['key', 'text', 'launch', 'powerOff', 'wake'] }],
        }),
        list: async () => ({
          tvs: [{ ...status, reachable: false, id: 'n1', family: 'android', name: 'Celular' }],
        }),
        wake: async () => status,
        key: async ({ key }: { key: string }) => {
          keys.push(key);
          return {};
        },
        forget: async () => ({}),
        addListener: () => ({ remove: () => undefined }),
      };
      Object.assign(window, { tvKeys: keys, Capacitor: { Plugins: { UniOverTv } } });
    },
    { account: OWNER_ID, stored: links },
  );
}

/** The two ways of having no server: the system knows there is no network, or the network just does not answer. */
const OUTAGES = [
  {
    name: 'no network',
    start: (context: BrowserContext) => context.setOffline(true),
    end: (context: BrowserContext) => context.setOffline(false),
  },
  {
    name: 'a network without internet',
    start: (context: BrowserContext) =>
      context.route('**/*', (route) => route.abort('internetdisconnected')),
    end: (context: BrowserContext) => context.unroute('**/*'),
  },
] as const;

const keysOf = (page: Page) =>
  page.evaluate(() => (window as unknown as { tvKeys: string[] }).tvKeys);
const okButton = (page: Page) => page.getByRole('button', { name: 'OK', exact: true });
const shortcuts = (page: Page) => page.locator('.shortcut:not(.add)');
const notice = (page: Page) => page.locator('.tv-notice.shown .label');
const title = (page: Page) => page.getByRole('heading', { level: 1 });

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app is an Android WebView');
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  tv.tvs = [TV, OTHER];
  await installFakeEventSource(page);
  identity.loggedIn = true;
});

/** One visit with network, which leaves the page and what it showed on the device. */
async function visitOnce(page: Page) {
  await page.goto('/tv/');
  await waitForServiceWorkerControl(page);
  await expect(shortcuts(page)).toHaveCount(3);
  await expect(title(page)).toContainText('Sala');
}

for (const outage of OUTAGES) {
  test(`the remote opens with ${outage.name} and the TV receives the key`, async ({
    context,
    page,
  }) => {
    await installFakeTvPlugin(context, { n1: TV.id });
    await visitOnce(page);
    const sentOnline = tv.keysSent().length;

    await outage.start(context);
    await page.goto('/tv/');
    await expect(okButton(page)).toBeEnabled();
    await okButton(page).click();
    await expect.poll(() => keysOf(page)).toEqual(['OK']);
    expect(tv.keysSent()).toHaveLength(sentOnline);
    // The list, the name and the shortcuts are the last ones seen.
    await expect(title(page).getByRole('button', { name: 'Sala, trocar de TV' })).toBeVisible();
    await expect(shortcuts(page)).toHaveCount(3);
    await expect(notice(page)).toHaveText('Sem Conexão');

    // The server is back: the same page goes on, on the same TV, and the line leaves.
    await page.evaluate(() => Object.assign(window, { samePage: true }));
    await outage.end(context);
    await expect(notice(page)).toHaveCount(0);
    await expect(title(page).getByRole('button', { name: 'Sala, trocar de TV' })).toBeVisible();
    await expect(shortcuts(page)).toHaveCount(3);
    await okButton(page).click();
    await expect.poll(() => keysOf(page)).toEqual(['OK', 'OK']);
    expect(await page.evaluate(() => 'samePage' in window)).toBe(true);
  });
}

test('a TV only of this phone can be chosen with no network', async ({ context, page }) => {
  await installFakeTvPlugin(context, { n1: null });
  await visitOnce(page);
  await context.setOffline(true);
  await page.goto('/tv/');
  await title(page).getByRole('button', { name: 'Sala, trocar de TV' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('button', { name: /Ocultas/ }).click();
  await sheet.getByRole('button', { name: /Celular/ }).click();
  await expect(okButton(page)).toBeEnabled();
  await okButton(page).click();
  await expect.poll(() => keysOf(page)).toEqual(['OK']);
});

test('signed out, the remote does not open without network', async ({ context, page }) => {
  await installFakeTvPlugin(context, { n1: TV.id });
  identity.loggedIn = false;
  await page.goto('/tv/');
  await expect(page).toHaveURL(/\/entrar/);
  await waitForServiceWorkerControl(page);
  await context.setOffline(true);
  await page.goto('/tv/');
  await expect(okButton(page).and(page.locator(':enabled'))).toHaveCount(0);
  expect(await keysOf(page)).toEqual([]);
});

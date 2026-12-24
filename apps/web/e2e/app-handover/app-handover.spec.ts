import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from '../tv/tv-mock';

test.use({ serviceWorkers: 'block' });

const MARK = 'sem-app';

let identity: IdentityMock;
let tv: TvMock;
let intents: string[];

test.beforeEach(async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'only a Chromium browser on Android opens apps');
  identity = await mockIdentityApi(context);
  identity.role = 'owner';
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  // A person's browser: under automation nothing is handed over.
  await context.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'webdriver', { get: () => false }),
  );
  intents = [];
  const cdp = await context.newCDPSession(page);
  await cdp.send('Page.enable');
  cdp.on('Page.frameRequestedNavigation', ({ url }) => {
    if (url.startsWith('intent:')) intents.push(url);
  });
});

async function openTv(page: Page, address = '/tv') {
  await page.goto(address);
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(ok(page)).toBeEnabled();
  await settle(page);
}

const ok = (page: Page) => page.getByRole('button', { name: 'OK', exact: true });
const menuItem = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const commands = () =>
  tv.requests.filter(
    ({ method, path }) => method === 'POST' && /key|commands|launch|text/.test(path),
  );

/** What the browser does with an `intent:` address when the package is not installed. */
const fallbackOf = (intent: string) =>
  decodeURIComponent(/S\.browser_fallback_url=([^;]*);/.exec(intent)![1]);

async function openMenu(page: Page) {
  await page.getByRole('button', { name: 'Mais opções' }).click();
  await expect(page.getByRole('dialog', { name: 'Mais opções' })).toBeVisible();
  await settle(page);
}

test('the first tap opens the app at the same address and sends nothing to the TV', async ({
  page,
}) => {
  await openTv(page, '/tv?origem=atalho');
  await ok(page).tap();
  await expect.poll(() => intents).toHaveLength(1);
  const { host, pathname, search } = new URL(page.url());
  expect(pathname + search).toMatch(/^\/tv\/?\?origem=atalho$/);
  expect(intents[0]).toContain(
    `intent://${host}${pathname}${search}#Intent;scheme=https;package=br.uniover.app;`,
  );
  await settle(page);
  expect(commands()).toEqual([]);
});

test('without the app the browser comes back, the mark leaves the address and the next tap sends the key', async ({
  page,
}) => {
  await openTv(page, '/tv?origem=atalho');
  await ok(page).tap();
  await expect.poll(() => intents).toHaveLength(1);

  const fallback = fallbackOf(intents[0]);
  expect(new URL(fallback).searchParams.has(MARK)).toBe(true);
  await openTv(page, fallback);
  await expect(page).toHaveURL(/\/tv\/?\?origem=atalho$/);
  await ok(page).tap();
  await expect.poll(() => commands()).toHaveLength(1);

  // Another visit: the browser is remembered.
  await openTv(page);
  await ok(page).tap();
  await expect.poll(() => commands()).toHaveLength(2);
  expect(intents).toHaveLength(1);
});

test('"Continuar no navegador" survives a reload, and "Abrir no aplicativo" undoes it', async ({
  page,
}) => {
  await openTv(page);
  await openMenu(page);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
  await screenshot(page, 'test-results/app-handover-menu.png');
  await menuItem(page, 'Continuar no navegador').tap();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await openTv(page);
  await ok(page).tap();
  await expect.poll(() => commands()).toHaveLength(1);
  expect(intents).toEqual([]);

  await openMenu(page);
  await menuItem(page, 'Abrir no aplicativo').tap();
  await expect.poll(() => intents).toHaveLength(1);
  expect(commands()).toHaveLength(1);
});

for (const path of ['/', '/tv/', '/pc/', '/treino/']) {
  test(`the manifest of ${path} names the app and still installs the web app`, async ({
    request,
  }) => {
    const manifest = (await (await request.get(`${path}manifest.webmanifest`)).json()) as {
      related_applications: { platform: string; id: string }[];
    };
    const position = manifest.related_applications.findIndex(
      ({ platform, id }) => platform === 'play' && id === 'br.uniover.app',
    );
    expect(position).toBeGreaterThanOrEqual(0);
    expect(position).toBeLessThan(3);
    expect(manifest).not.toHaveProperty('prefer_related_applications');
  });
}

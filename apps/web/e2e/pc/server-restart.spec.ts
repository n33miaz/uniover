import type { BrowserContext, Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { PcMock, PcStatusBody, mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc, rtcLog } from './rtc-fake';

// The API is simulated by the routes of Playwright, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

/** Nothing is said about a drop before this (`QUIET_DROP_MS` in the app). */
const QUIET_MS = 20_000;
/** How long the PC takes to reach the new process: until then it answers that the account has no PC. */
const PC_RETURN_MS = 3_000;
/** Everything the app says when it lost the server, the session or the PC. */
const RECONNECT_TEXT =
  'reconect|sem conexão|sem rede|desconectad|desligad|sessão a confirmar|sem resposta do servidor|sua sessão|entre de novo|nenhum pc|conectar o pc|serviço fora';

const CONNECTED: PcStatusBody = {
  available: true,
  online: true,
  apps: [],
  capabilities: ['pc.clipboard.v1', 'pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'],
  agentId: 'pc-desk',
  name: 'Desk',
};
const UNKNOWN: PcStatusBody = { available: false, online: false, apps: [], capabilities: [] };

let identity: IdentityMock;
let pc: PcMock;
let server: { mode: 'up' | 'cut' | 'proxy' | 'held' };
/** The requests the proxy keeps open: how many renewals are among them, and what lets them all go on. */
let held: { renewals: number; release: () => void; released: Promise<void> };

/** The access token has little life left, so the renewal falls inside the drop. */
async function shortTokens(context: BrowserContext): Promise<void> {
  await context.route('**/api/v1/identity/auth/refresh', async (route) => {
    const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
    const token = `${part({ alg: 'HS256' })}.${part({ sub: 'u1', n: identity.issuedTokens.length })}.x`;
    identity.issuedTokens.push(token);
    await route.fulfill({
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accessToken: token, expiresIn: 70 }),
    });
  });
}

/** Between the page and the API: no answer at all, the page of the proxy, or a request that stays open. */
async function placeServer(context: BrowserContext): Promise<void> {
  await context.route(/\/(api|health)\//, async (route) => {
    if (server.mode === 'cut') return route.abort('connectionreset');
    if (server.mode === 'proxy') {
      return route.fulfill({
        status: 503,
        headers: { 'content-type': 'text/html' },
        body: '<html><body>Service Unavailable</body></html>',
      });
    }
    if (server.mode === 'held') {
      if (route.request().url().includes('/auth/refresh')) held.renewals++;
      await held.released;
    }
    return route.fallback();
  });
}

/** Writes down, with its time, every text about the drop that shows up, even for one frame. */
async function watchTexts(page: Page): Promise<void> {
  await page.evaluate((pattern) => {
    const w = window as unknown as { __said: { at: number; text: string }[]; __page: string };
    w.__said = [];
    w.__page = 'the same page';
    const started = performance.now();
    const about = new RegExp(pattern, 'i');
    const look = () => {
      const line = document.body.innerText.split('\n').find((text) => about.test(text));
      if (line) w.__said.push({ at: performance.now() - started, text: line });
      requestAnimationFrame(look);
    };
    look();
  }, RECONNECT_TEXT);
}

const said = (page: Page) =>
  page.evaluate(
    () => (window as unknown as { __said: { at: number; text: string }[] }).__said ?? null,
  );

test.beforeEach(async ({ context, page }) => {
  server = { mode: 'up' };
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  held = { renewals: 0, release, released };
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await shortTokens(context);
  pc = await mockPcApi(context, identity);
  pc.status = CONNECTED;
  await mockTvApi(context, identity);
  await placeServer(context);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

for (const seconds of [5, 40]) {
  test(`the PC screen goes through ${seconds} s without the server and a new process`, async ({
    page,
  }) => {
    test.setTimeout(seconds * 1_000 + 60_000);
    await page.goto('/pc/tela');
    await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1920, height: 1080 }]);
    await injectRtcScreenFrame(page);
    const canvas = page.locator('canvas[aria-label="Tela do PC"]');
    await expect(canvas).toBeVisible();
    await settle(page);
    const opened = (await rtcLog(page))!.connections;
    await watchTexts(page);

    server.mode = 'cut';
    await page.waitForTimeout((seconds * 1_000) / 2);
    server.mode = 'proxy';
    await page.waitForTimeout((seconds * 1_000) / 2);
    pc.status = UNKNOWN;
    pc.commandFailure = { status: 409, kind: 'pc-unavailable' };
    server.mode = 'up';
    // The new process answers, and the PC is not there yet.
    const asked = pc.requests.length;
    await expect
      .poll(() => pc.requests.slice(asked).some((r) => r.path === '/status'), { timeout: 15_000 })
      .toBe(true);
    await page.waitForTimeout(PC_RETURN_MS);
    await expect(canvas).toBeVisible();
    pc.status = CONNECTED;
    pc.commandFailure = null;
    const back = pc.requests.length;
    await expect
      .poll(() => pc.requests.slice(back).some((r) => r.path === '/status'), { timeout: 15_000 })
      .toBe(true);

    // The same page, in the same place: no sign-in, no reload.
    expect(new URL(page.url()).pathname).toBe('/pc/tela');
    expect(await page.evaluate(() => (window as unknown as { __page?: string }).__page)).toBe(
      'the same page',
    );
    await expect(canvas).toBeVisible();
    const words = (await said(page))!;
    expect(words.filter(({ at }) => at < QUIET_MS)).toEqual([]);
    // It works again by itself, on the very channel that was open.
    const log = (await rtcLog(page))!;
    expect(log.connections).toBe(opened);
    expect(log.input.filter((message) => message['k'] === 'bye')).toEqual([]);
    await page.getByRole('link', { name: 'Mouse' }).click();
    await expect(page.locator('[data-phase="ready"]').first()).toBeVisible();
    await page.locator('.pad').click();
    await expect
      .poll(async () => (await rtcLog(page))!.input.filter((m) => m['k'] === 'cmd').length)
      .toBeGreaterThan(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect((await said(page))!.filter(({ at }) => at < QUIET_MS)).toEqual([]);
  });
}

test('a renewal the proxy holds open does not stop the page, and its late answer still counts', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.goto('/pc');
  await expect(page.locator('.pad')).toBeVisible();
  await watchTexts(page);

  // The token asks to be renewed 10 s after it came: from there on every call needs the renewal.
  server.mode = 'held';
  await expect.poll(() => held.renewals, { timeout: 70_000 }).toBe(1);
  server.mode = 'up';
  const asked = pc.requests.length;
  // Only that renewal is still open. The calls stop waiting for it and go with the token that still lasts.
  await expect.poll(() => pc.requests.length, { timeout: 40_000 }).toBeGreaterThan(asked);
  expect(held.renewals).toBe(1);
  expect(new URL(page.url()).pathname).toMatch(/^\/pc\/?$/);

  const issued = identity.issuedTokens.length;
  held.release();
  await expect.poll(() => identity.issuedTokens.length).toBe(issued + 1);
  const renewed = pc.requests.length;
  await page.locator('.pad').click();
  await expect.poll(() => pc.requests.length, { timeout: 15_000 }).toBeGreaterThan(renewed);
  expect(new URL(page.url()).pathname).toMatch(/^\/pc\/?$/);
  expect(await page.evaluate(() => (window as unknown as { __page?: string }).__page)).toBe(
    'the same page',
  );
});

test('a session that ended during the drop still goes to the sign-in', async ({
  page,
  context,
}) => {
  await page.goto('/pc');
  await expect(page.locator('.pad')).toBeVisible();
  server.mode = 'cut';
  await page.waitForTimeout(2_000);
  await context.route('**/api/v1/identity/auth/refresh**', (route) =>
    route.fulfill({
      status: 401,
      headers: { 'content-type': 'application/problem+json' },
      body: JSON.stringify({ type: 'https://uniover.app/problems/unauthenticated', status: 401 }),
    }),
  );
  identity.issuedTokens.length = 0;
  server.mode = 'up';
  await expect(page).toHaveURL(/\/entrar/, { timeout: 20_000 });
});

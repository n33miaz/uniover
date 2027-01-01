import type { BrowserContext, Page } from '@playwright/test';
import { type IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { type ClimateMock, mockClimateApi } from '../climate-mock';
import { expect, test } from '../fixtures';
import { type FilesPc, installFilesPc } from '../pc/files-fake';
import { type PcMock, mockPcApi } from '../pc/pc-mock';
import {
  dropRtc,
  injectRtcScreenFrame,
  injectRtcScreenMonitors,
  installFakeRtc,
} from '../pc/rtc-fake';
import { HOT_STATE, type TvMock, emitSse, installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { ROOM, installFakeVacuum } from '../vacuum-mock';
import { markPage, said, samePage, uncovered } from './restart-kit';

/**
 * The program of the PC restarts to enter a new version (the swap without downtime is off): what each module shows
 * meanwhile, and that it comes back without a touch. The server behaves as the real one does in those seconds: the PC still
 * counts as connected (`PresenceGraceSeconds`, 150), a command waits for it, and one that waited too long is refused as
 * "reconnecting".
 */
test.use({ serviceWorkers: 'block' });
test.describe.configure({ timeout: 60_000 });

/** The README of the agent says from 5 to 15 s. */
const RESTART_MS = 12_000;
/**
 * A restart past 20 s that ends with no try on its way: the screen asks by itself 20 s after the fall, the server holds that try
 * for 5 s, and the next one would leave 3 to 4 s after the return. (At 22 s the held try gets the PC without any help.)
 */
const LONG_RESTART_MS = 26_000;
/** `ImmediateReconnectWaitSeconds`: how long a command to the PC waits for it. */
const PC_WAIT_MS = 5_000;
/** `CommandTimeoutSeconds` of the TV: how long the answer to a key is waited for. */
const TV_WAIT_MS = 8_000;

let identity: IdentityMock;
let pc: PcMock;
let tv: TvMock;
let climate: ClimateMock;
let files: FilesPc;
/** Set while the program is down; ends when it is back. */
let back: Promise<void> | null;
let returning: ReturnType<typeof setTimeout> | undefined;

/** In front of the simulated API: while the program is down, what needs it waits and is then refused. */
async function placeAgent(context: BrowserContext): Promise<void> {
  const gate = (pattern: RegExp, waitMs: number, kind: string, extra: object) =>
    context.route(pattern, async (route) => {
      if (!back || route.request().method() !== 'POST') return route.fallback();
      const returned = await Promise.race([
        back.then(() => true),
        new Promise<boolean>((done) => setTimeout(() => done(false), waitMs)),
      ]);
      if (returned) return route.fallback();
      return route.fulfill({
        status: 503,
        headers: { 'content-type': 'application/problem+json' },
        body: JSON.stringify({
          type: `https://uniover.app/problems/${kind}`,
          title: kind,
          status: 503,
          ...extra,
        }),
      });
    });
  await gate(/\/api\/v1\/pc\//, PC_WAIT_MS, 'agent-reconnecting', {});
  await gate(/\/api\/v1\/tv\/keys/, TV_WAIT_MS, 'agent-offline', { reconnecting: true });
}

/** The program ends now, with the direct channel, and another one is there after `downMs`. */
async function restartAgent(page: Page, downMs = RESTART_MS): Promise<void> {
  await dropRtc(page);
  // The network of the phone is fine: what refuses the next tries is the server, which has no program to hand them to.
  await page.evaluate(() => ((window as unknown as { __rtcBroken: boolean }).__rtcBroken = false));
  let arrive!: () => void;
  clearTimeout(returning);
  back = new Promise<void>((done) => (arrive = done));
  returning = setTimeout(() => {
    back = null;
    arrive();
  }, downMs);
}

const measure = (description: string) =>
  test.info().annotations.push({ type: 'measure', description });

test.afterEach(() => clearTimeout(returning));

test.beforeEach(async ({ context, page }) => {
  back = null;
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  tv = await mockTvApi(context, identity);
  climate = await mockClimateApi(context);
  await placeAgent(context);
  await installFakeEventSource(page);
  await installFakeRtc(page);
  files = await installFilesPc(page, pc);
});

const direct = (page: Page) =>
  expect(page.locator('.head .status')).toHaveAttribute('data-transport', 'direct');

test('PC control: a touch in the middle is told, and the next one works by itself', async ({
  page,
}) => {
  await page.goto('/pc');
  await expect(page.locator('.pad')).toBeVisible();
  await uncovered(page);
  await markPage(page);
  await restartAgent(page);
  await page.locator('.pad').click();
  await expect.poll(() => said(page), { timeout: 10_000 }).toContain('O PC está reconectando.');
  expect(pc.sent('/click')).toEqual([]);

  await back;
  await page.locator('.pad').click();
  await expect.poll(() => pc.sent('/click')).toHaveLength(1);
  expect(await samePage(page)).toBe(true);
});

test('PC control: a touch close to the return waits for it and arrives once', async ({ page }) => {
  await page.goto('/pc');
  await expect(page.locator('.pad')).toBeVisible();
  await uncovered(page);
  await markPage(page);
  await restartAgent(page);
  await page.waitForTimeout(RESTART_MS - PC_WAIT_MS + 1_000);
  await page.locator('.pad').click();
  await expect.poll(() => pc.sent('/click'), { timeout: 10_000 }).toHaveLength(1);
  await page.waitForTimeout(500);
  expect(pc.sent('/click')).toHaveLength(1);
  expect((await said(page)).filter((line) => /reconect|desconect/i.test(line))).toEqual([]);
});

test('PC screen: the picture comes back without a touch', async ({ page }) => {
  pc.status = {
    ...pc.status,
    capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'],
  };
  await page.goto('/pc/tela');
  const monitors = [{ id: 1, primary: true, width: 1920, height: 1080 }];
  await injectRtcScreenMonitors(page, monitors);
  await injectRtcScreenFrame(page);
  const picture = page.locator('canvas[aria-label="Tela do PC"]');
  await expect(picture).toBeVisible();
  await uncovered(page);
  await markPage(page);

  await restartAgent(page);
  await back;
  const returned = Date.now();
  await injectRtcScreenMonitors(page, monitors, 2);
  await injectRtcScreenFrame(page);
  measure(`screen asked again and back ${Date.now() - returned} ms after the program`);
  await expect(picture).toBeVisible();
  measure(`said meanwhile: ${JSON.stringify(await said(page))}`);
  await expect(page.getByRole('button', { name: 'Tentar de Novo' })).toHaveCount(0);
  expect(await samePage(page)).toBe(true);
});

/** What `GET /devices/events` tells of a PC: every one as it opens, and the one that changed. It names them by their slug. */
const presence = (connectedSince: string, capabilities: readonly string[]) => ({
  agents: [{ agentId: 'pc-inventado', connected: true, connectedSince, capabilities }],
});

for (const downMs of [RESTART_MS, LONG_RESTART_MS]) {
  test(`PC screen: told that the PC is back after ${downMs / 1_000} s, it asks again at once`, async ({
    page,
    context,
  }) => {
    const id = '0192f1e4-7b3a-7c2e-9d11-5a4b6c7d8e77';
    const capabilities = ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'];
    pc.status = { ...pc.status, agentId: id, capabilities };
    await context.route('**/api/v1/devices/agents', (route) =>
      route.fulfill({ json: [{ id, slug: 'pc-inventado' }] }),
    );
    await page.goto('/pc/tela');
    const monitors = [{ id: 1, primary: true, width: 1920, height: 1080 }];
    await injectRtcScreenMonitors(page, monitors);
    await injectRtcScreenFrame(page);
    const picture = page.locator('canvas[aria-label="Tela do PC"]');
    await expect(picture).toBeVisible();
    await uncovered(page);
    await markPage(page);

    const before = new Date().toISOString();
    await restartAgent(page, downMs);
    await page.waitForTimeout(downMs - 1_000);
    // Within its grace the server still counts the PC as connected, since the connection that ended.
    await emitSse(page, 'agent.presence.snapshot', presence(before, capabilities));
    await back;
    const returned = Date.now();
    const asked = page.waitForRequest('**/api/v1/pc/rtc/offer', { timeout: 20_000 });
    const now = new Date().toISOString();
    await emitSse(page, 'agent.presence', presence(now, []));
    await emitSse(page, 'agent.presence', presence(now, capabilities));
    await asked;
    const askedMs = Date.now() - returned;
    measure(`screen asked again ${askedMs} ms after the program`);
    await injectRtcScreenMonitors(page, monitors, 2);
    await injectRtcScreenFrame(page);
    await expect(picture).toBeVisible();
    measure(`screen back ${Date.now() - returned} ms after the program`);
    expect(askedMs).toBeLessThan(2_000);
    expect(await samePage(page)).toBe(true);
  });
}

test('PC files: a file on the way goes on from where it stopped', async ({ page }) => {
  pc.status = {
    ...pc.status,
    capabilities: ['pc.rtc.v1', 'pc.clipboard.v1', 'pc.clipboard.read.v1', 'pc.files.v1'],
  };
  await page.goto('/pc');
  await direct(page);
  await page.locator('app-pc-bottom-keys [data-key="clipboard"]').click();
  await expect(page.getByRole('dialog', { name: 'Área de Transferência' })).toBeVisible();
  await files.hold(page);
  const size = 3 * 1024 * 1024;
  await page
    .locator('app-pc-files-section input[type="file"]')
    .setInputFiles([
      { name: 'inventado.txt', mimeType: 'text/plain', buffer: Buffer.alloc(size, 'a') },
    ]);
  await expect
    .poll(() => pc.requests.filter(({ path }) => path === '/files/put').length)
    .toBeGreaterThan(0);
  await markPage(page);
  await restartAgent(page);
  await files.resume(page);
  await back;
  const returned = Date.now();
  await expect
    .poll(async () => (await said(page)).some((line) => line.startsWith('Enviado para')), {
      timeout: 30_000,
    })
    .toBe(true);
  measure(`file whole ${Date.now() - returned} ms after the program`);
  measure(`said meanwhile: ${JSON.stringify(await said(page))}`);
});

/** The TV remote with a key pressed while the program is down, up to the sheet that tells it. */
async function pressWithoutThePc(page: Page) {
  await page.goto('/tv');
  const louder = page.getByRole('button', { name: 'Aumentar o volume', exact: true });
  await expect(louder).toBeEnabled();
  await uncovered(page);
  await markPage(page);
  await restartAgent(page);
  await louder.click();
  const sheet = page.getByRole('dialog').filter({ hasText: 'O PC está reconectando.' });
  await expect(sheet).toBeVisible({ timeout: TV_WAIT_MS + 3_000 });
  expect(tv.keysSent()).toEqual([]);
  return { louder, sheet };
}

/** The program is back and the server tells the page, as it does when the PC connects. */
async function tvIsBack(page: Page): Promise<void> {
  await back;
  await emitSse(page, 'tv.state', { ...HOT_STATE, updatedAt: new Date().toISOString() });
}

test('TV: a key in the middle is told, and the next one works', async ({ page }) => {
  const { louder, sheet } = await pressWithoutThePc(page);
  await sheet.getByRole('button', { name: 'Fechar' }).click();
  await expect(sheet).toHaveCount(0);
  await tvIsBack(page);
  await louder.click();
  await expect.poll(() => tv.keysSent()).toHaveLength(1);
  expect(await samePage(page)).toBe(true);
});

test('TV: the notice of the restart leaves by itself when the PC is back', async ({ page }) => {
  const { sheet } = await pressWithoutThePc(page);
  await tvIsBack(page);
  await expect(sheet).toHaveCount(0, { timeout: 3_000 });
  expect(tv.keysSent(), 'the key is not sent again').toEqual([]);
  expect(await samePage(page)).toBe(true);
});

test('the air conditioner, the vacuum, the training, the home and the settings do not notice', async ({
  page,
  context,
}) => {
  await installFakeVacuum(context, { units: [ROOM] });
  for (const path of ['/', '/treino', '/aspirador', '/ajustes', '/ar']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
    await uncovered(page);
    await page.waitForTimeout(500);
    await markPage(page);
    await restartAgent(page, 60_000);
    if (path === '/ar') {
      await page.getByRole('button', { name: 'Mais um grau' }).click();
      await expect
        .poll(() => climate.requests.filter(({ method }) => method !== 'GET').length)
        .toBe(1);
    }
    await page.waitForTimeout(2_000);
    expect(
      (await said(page)).filter((line) => /reconect|desconect|desligad|sem conex/i.test(line)),
      path,
    ).toEqual([]);
  }
});

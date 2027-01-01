import type { Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { type DevicesMock, mockDevicesApi, storedAgent } from '../devices/devices-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { type PcMock, READY, mockPcApi } from './pc-mock';
import {
  byeRtc,
  closeRtcScreen,
  injectRtcScreenFrame,
  injectRtcScreenMonitors,
  installFakeRtc,
  rtcLog,
} from './rtc-fake';

test.use({ serviceWorkers: 'block' });

const PC = '00000000-0000-4000-8000-000000000001';
const SESSION = '00000000-0000-4000-8000-0000000000aa';
const SECRET = 'Marca-9f3';
const TOKEN = 'a'.repeat(32);

let devices: DevicesMock;
let pc: PcMock;
/** What the PC reports, and each call to the routes of this mode, in order. */
let waiting: boolean;
let calls: { path: string; body: string | null }[];

/** A passkey that answers at once, in both engines: what is under test is what comes after it. */
async function answerPasskeys(page: Page) {
  await page.addInitScript(() => {
    const bytes = (value: number) => new Uint8Array([value]).buffer;
    const w = window as unknown as { __passkeys: number };
    w.__passkeys = 0;
    // WebKit on Linux has no WebAuthn: the dialog asks for both of these before it confirms.
    if (!('PublicKeyCredential' in window)) {
      Object.defineProperty(window, 'PublicKeyCredential', { value: class {}, configurable: true });
    }
    const get = () => {
      w.__passkeys++;
      return Promise.resolve({
        id: 'cred',
        rawId: bytes(1),
        type: 'public-key',
        response: {
          authenticatorData: bytes(2),
          clientDataJSON: bytes(3),
          signature: bytes(4),
          userHandle: null,
        },
        getClientExtensionResults: () => ({}),
      } as unknown as Credential);
    };
    Object.defineProperty(navigator, 'credentials', { value: { get }, configurable: true });
  });
}

test.beforeEach(async ({ context, page }) => {
  waiting = true;
  calls = [];
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  identity.passkeys.push({
    id: 'p1',
    rawId: 'AQ',
    name: 'Celular',
    createdAt: '2026-10-18T12:00:00Z',
    lastUsedAt: null,
  });
  devices = await mockDevicesApi(context, identity);
  devices.agents.push({ ...storedAgent({ id: PC, connected: false }), own: true } as never);
  pc = await mockPcApi(context, identity);
  pc.status = { ...READY, agentId: PC, name: 'PC de casa' };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page, { caps: ['pc.key.v2', 'pc.tap.v1', 'pc.text.v2', 'pc.text.v3'] });
  await answerPasskeys(page);
  await context.route(`**/api/v1/devices/agents/${PC}/prelogon**`, (route) => {
    const path = new URL(route.request().url()).pathname.split('/prelogon')[1];
    if (route.request().method() === 'GET') {
      return route.fulfill({ status: 200, json: { available: waiting } });
    }
    calls.push({ path, body: route.request().postData() });
    return route.fulfill({
      status: 200,
      json: path.endsWith('/approval')
        ? { accepted: true }
        : { sessionId: SESSION, sdp: 'v=0', token: TOKEN },
    });
  });
});

const field = (page: Page) => page.getByLabel('Digite aqui a senha ou o PIN');
const openButton = (page: Page) =>
  page.getByRole('button', { name: 'Abrir Tela de Entrada', exact: true });
const passkeys = (page: Page) =>
  page.evaluate(() => (window as unknown as { __passkeys: number }).__passkeys);

async function confirmAndShow(page: Page) {
  const dialog = page.getByRole('dialog', { name: 'Confirmar com passkey' });
  await expect(dialog).toContainText('abrir a tela de entrada do Windows de um computador');
  // The connection the passkey is for is set up; nothing is approved nor shown yet.
  expect(calls.map(({ path }) => path)).toEqual(['/sessions']);
  expect((await rtcLog(page))?.connections).toBe(1);
  await expect(field(page)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Confirmar', exact: true }).click();
  await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 640, height: 360 }]);
  await injectRtcScreenFrame(page);
  await expect(field(page)).toBeFocused();
  await expect(page.locator('canvas')).toHaveJSProperty('width', 640);
}

test('from the list of computers to the remote: one action, one passkey, typing, and the sign-in', async ({
  page,
}) => {
  const outgoing: string[] = [];
  page.on('request', (request) =>
    outgoing.push(JSON.stringify([request.url(), request.headers(), request.postData()])),
  );
  await page.goto('/ajustes/dispositivos');
  await page.getByRole('button', { name: 'Entrar no Windows de PC de casa' }).click();
  await confirmAndShow(page);
  expect(await passkeys(page)).toBe(1);

  await field(page).pressSequentially(SECRET);
  await field(page).press('Enter');
  await expect(field(page)).toHaveValue('');
  const sent = (await rtcLog(page))!.input.filter(({ k }) => k === 'cmd');
  expect(sent.map(({ b }) => (b as { text?: string }).text ?? '').join('')).toBe(SECRET);
  expect(sent.at(-1)).toMatchObject({ t: 'pc.key.v2', b: { key: 'ENTER' } });
  expect(calls.map(({ path }) => path)).toEqual(['/sessions', `/sessions/${SESSION}/approval`]);
  expect(JSON.stringify([calls, devices.requests, pc.requests])).not.toContain(SECRET);
  expect(
    await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])),
  ).not.toContain(SECRET);

  waiting = false;
  await byeRtc(page, 'signed_in');
  await expect(
    page.getByRole('status').filter({ hasText: 'Alguém entrou no Windows' }),
  ).toBeVisible();
  await expect(field(page)).toHaveCount(0);

  devices.agents[0].connected = true;
  await expect(page).toHaveURL(/\/pc\/?$/);
  await expect(page.locator('app-pc-page')).toBeVisible();

  // The token goes to the PC on the direct channel and in no HTTP request.
  expect(JSON.stringify((await rtcLog(page))!.input)).toContain(TOKEN);
  expect(outgoing.join('\n')).toContain(`/sessions/${SESSION}/approval`);
  expect(outgoing.join('\n')).not.toContain(TOKEN);
});

test('a computer that does not wait for a sign-in has no action', async ({ page }) => {
  waiting = false;
  const read = page.waitForResponse((response) => response.url().endsWith('/prelogon'));
  await page.goto('/ajustes/dispositivos');
  await read;
  await expect(page.getByText('PC de casa', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Entrar no Windows/ })).toHaveCount(0);
});

for (const width of [390, 320]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`fits ${width} px in the ${colorScheme} theme, with reduced motion and names for the screen reader`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.setViewportSize({ width, height: 664 });
      const check = async (state: string) => {
        await settle(page);
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
        await screenshot(
          page,
          `test-results/prelogon-${state}-${width}-${colorScheme}-${info.project.name}.png`,
        );
      };
      await page.goto(`/pc?entrada=${PC}`);
      await expect(openButton(page)).toBeVisible();
      await check('ready');

      await openButton(page).click();
      await confirmAndShow(page);
      await expect(page.getByRole('img', { name: 'Tela de entrada do Windows' })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Teclas' }).getByRole('button')).toHaveCount(6);
      await check('live');

      await closeRtcScreen(page);
      await expect(
        page.getByRole('status').filter({ hasText: 'A conexão terminou.' }),
      ).toBeVisible();
      await check('ended');
    });
  }
}

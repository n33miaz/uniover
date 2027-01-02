import type { Page } from '@playwright/test';
import { type IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { mockHomeDevices } from '../home/home-devices';
import { TV_LIST_URL } from '../tv-list-url';
import {
  HOT_STATE,
  type MockTv,
  type MockTvState,
  SHORTCUTS,
  type TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

// What the screens say when a PC or a TV of the account is away, and when it comes back. The journeys of the permission
// and of a TV that is off are in tv-journeys.spec.ts.

// The API is played by routes of Playwright, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SALA: MockTv = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Sala',
  isDefault: true,
  agentSlug: 'pc-sala',
  kind: 'android',
  online: true,
  capabilities: ['tv.adb', 'tv.text.v1'],
  isOwner: true,
};

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

const notice = (page: Page) => page.locator('.tv-notice.shown');
/** The apps of the TV, without the button that chooses them. */
const apps = (page: Page) => page.locator('.shortcuts .shortcut:not(.add)');
const tryAgain = (page: Page) => page.getByRole('button', { name: /^Tentar( de Novo)?$/ });

/** Opens the remote and delivers what the stream says first. */
async function openTv(page: Page, state: MockTvState) {
  tv.state = state;
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', state);
}

test.describe('apps that did not come', () => {
  const PC_OFF: MockTvState = {
    ...HOT_STATE,
    agentOnline: false,
    connection: 'disconnected',
    volume: null,
    offlineSince: '2026-10-28T22:24:00Z',
  };
  const TV_OFF: MockTvState = {
    ...HOT_STATE,
    power: 'off',
    volume: null,
    link: { version: 1, state: 'tv_off' },
  };

  for (const { who, away } of [
    { who: 'PC', away: PC_OFF },
    { who: 'TV', away: TV_OFF },
  ]) {
    test(`the ${who} returns: they appear by themselves`, async ({ page }) => {
      tv.tvs = [{ ...SALA }];
      tv.shortcuts = [];
      await openTv(page, away);
      await expect(notice(page)).toBeVisible();
      await expect(apps(page)).toHaveCount(0);

      // The state comes back first; the list is only ready in the server a moment later, with no event to tell it.
      tv.state = { ...HOT_STATE };
      await emitSse(page, 'tv.state', HOT_STATE);
      await expect(notice(page)).toHaveCount(0);
      const readings = () =>
        tv.requests.filter(({ method, path }) => method === 'GET' && path === '/shortcuts').length;
      const before = readings();
      await expect.poll(readings).toBeGreaterThan(before);
      tv.shortcuts = SHORTCUTS.map((app) => ({ ...app }));

      await expect(apps(page)).toHaveCount(SHORTCUTS.length, { timeout: 15_000 });
      await expect(tryAgain(page)).toHaveCount(0);
    });
  }
});

test.describe('the home with the default TV off', () => {
  const OFF: MockTv = { ...SALA, online: false };
  const QUARTO: MockTv = {
    ...SALA,
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Quarto',
    isDefault: false,
    agentSlug: 'pc-quarto',
  };
  const indicator = (page: Page) => page.locator('.agent-status');

  test.beforeEach(() => {
    tv.state = { ...HOT_STATE, agentOnline: false, connection: 'disconnected', volume: null };
  });

  test('says connected with another TV online', async ({ context, page }) => {
    await mockHomeDevices(context, identity, tv);
    await context.route(TV_LIST_URL, (route) => route.fulfill({ json: { items: [OFF, QUARTO] } }));
    await page.goto('/');
    await expect(indicator(page)).toHaveAttribute('aria-label', '1 TV conectada');
    await expect(indicator(page)).toHaveAttribute('data-state', 'connected');
  });

  test('says connected with a PC online', async ({ context, page }) => {
    await mockHomeDevices(context, identity, tv, { available: true, online: true });
    await page.goto('/');
    await expect(indicator(page)).toHaveAttribute('aria-label', '1 computador conectado');
    await expect(indicator(page)).toHaveAttribute('data-state', 'connected');
  });
});

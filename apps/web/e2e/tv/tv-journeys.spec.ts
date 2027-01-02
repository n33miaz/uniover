import type { BrowserContext, Page } from '@playwright/test';
import { type IdentityMock, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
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
import { installApp } from './tv-phone-app';

// The state and the permission of one TV, followed from one device to another. Each journey is one a person went through.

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
/** The same TV when only a phone was paired with it. */
const BY_PHONE: MockTv = {
  ...SALA,
  agentSlug: null,
  online: false,
  capabilities: [],
  appOnly: true,
};
const PC = { slug: 'pc-sala', name: 'Notebook da Sala', online: true };

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  tv = await mockTvApi(context, identity);
  await context.route(/\/api\/v1\/tv\/config$/, (route) =>
    route.fulfill({ json: { agents: [PC] } }),
  );
  await installFakeEventSource(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

const notice = (page: Page) => page.locator('.tv-notice.shown');
const okButton = (page: Page) => page.getByRole('button', { name: 'OK', exact: true });
/** The apps of the TV, without the button that chooses them. */
const apps = (page: Page) => page.locator('.shortcuts .shortcut:not(.add)');
/** Every way the page has to ask for another try. */
const tryAgain = (page: Page) => page.getByRole('button', { name: /^Tentar( de Novo)?$/ });

/** The TV in use, as an earlier visit left it. */
const choose = (context: BrowserContext, { id, isDefault, appOnly }: MockTv) =>
  context.addInitScript(
    ({ key, value }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
    },
    { key: `uniover.tv.selected.${OWNER_ID}`, value: JSON.stringify({ id, isDefault, appOnly }) },
  );

/** Opens the remote and delivers what the stream says first. */
async function openTv(page: Page, state: MockTvState) {
  tv.state = state;
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', state);
}

test.describe('a TV that is off', () => {
  for (const { how, state } of [
    {
      how: 'out of the network',
      state: {
        ...HOT_STATE,
        connection: 'disconnected',
        power: 'unknown',
        volume: null,
        link: { version: 1, state: 'tv_unresponsive' },
      },
    },
    {
      how: 'in standby',
      state: { ...HOT_STATE, power: 'off', link: { version: 1, state: 'tv_standby' } },
    },
  ]) {
    test(`${how}: every button offers to turn it on, and none to turn it off`, async ({ page }) => {
      tv.tvs = [{ ...SALA }];
      await openTv(page, state);
      await expect(notice(page).getByRole('button', { name: 'Ligar a TV' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Desligar a TV' })).toHaveCount(0);

      await page.locator('header').getByRole('button', { name: 'Ligar a TV' }).click();
      const sheet = page.getByRole('dialog', { name: 'Ligar a TV' });
      await expect(sheet.getByRole('button', { name: 'Desligar', exact: true })).toHaveCount(0);
      await sheet.getByRole('button', { name: 'Ligar', exact: true }).click();
      await expect.poll(() => tv.count('/power/on')).toBe(1);

      tv.state = { ...HOT_STATE };
      await emitSse(page, 'tv.state', HOT_STATE);
      await expect(notice(page)).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Desligar a TV' })).toBeEnabled();
      expect(tv.count('/power/on')).toBe(1);
      expect(tv.count('/power/off')).toBe(0);
    });
  }
});

test('a TV paired by the phone opens on the web through the PC that is on, with no tap', async ({
  context,
  page,
}) => {
  tv.tvs = [{ ...BY_PHONE }];
  const opened: unknown[] = [];
  await context.route(`**/api/v1/tv/tvs/${SALA.id}/open`, (route) => {
    opened.push(route.request().postDataJSON());
    tv.tvs = [{ ...SALA, link: { version: 1, state: 'ready' } }];
    return route.fulfill({ json: { status: 'ok', tvId: SALA.id, pc: null, inUseTv: null } });
  });
  await choose(context, BY_PHONE);
  await page.goto('/tv');

  await expect(okButton(page)).toBeEnabled();
  await waitForTvStream(page, tv);
  await okButton(page).click();
  await expect.poll(() => tv.keysSent()).toEqual(['OK']);
  await expect(apps(page)).toHaveCount(SHORTCUTS.length);
  await expect(tryAgain(page)).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(opened).toEqual([{}]);
});

test('a phone that lost the permission pairs again with the same record, asked once', async ({
  context,
  page,
}) => {
  tv.tvs = [{ ...BY_PHONE }];
  const registered: unknown[] = [];
  await context.route(TV_LIST_URL, (route) => {
    if (route.request().method() === 'GET') return route.fallback();
    registered.push(route.request().postDataJSON());
    return route.fulfill({ status: 500 });
  });
  await installApp(context, { n1: SALA.id });
  await choose(context, BY_PHONE);
  // The TV refuses the phone until it is paired again. Meanwhile another TV of the home is the only one that answers.
  await context.addInitScript(() => {
    const { UniOverTv } = (
      window as unknown as {
        Capacitor: { Plugins: { UniOverTv: Record<string, (options: object) => unknown> } };
      }
    ).Capacitor.Plugins;
    const { wake, pairStart, pairFinish } = UniOverTv;
    const asked: object[] = [];
    const seen = { name: 'Quarto' };
    let lost = sessionStorage.getItem('paired') === null;
    Object.assign(window, { tvAsked: asked, tvSeen: seen });
    Object.assign(UniOverTv, {
      wake: (options: object) =>
        lost
          ? Promise.reject(Object.assign(new Error('not_paired'), { code: 'not_paired' }))
          : wake(options),
      discover: async () => ({ tvs: [{ id: 'f1', family: 'android', name: seen.name }] }),
      pairStart: (options: object) => {
        asked.push(options);
        return pairStart(options);
      },
      pairFinish: (options: object) => {
        lost = false;
        sessionStorage.setItem('paired', 'yes');
        return pairFinish(options);
      },
    });
  });
  const asked = () => page.evaluate(() => (window as unknown as { tvAsked: object[] }).tvAsked);
  const keys = () => page.evaluate(() => (window as unknown as { tvKeys: string[] }).tvKeys);
  const link = () =>
    page.evaluate(
      (key) => JSON.parse(localStorage.getItem(key)!) as object,
      `uniover.tv.phone.${OWNER_ID}`,
    );

  await page.goto('/tv');
  const pair = page.getByRole('button', { name: 'Parear', exact: true });
  const sheet = page.getByRole('dialog', { name: 'Parear a TV' });
  await pair.click();
  await expect(sheet.getByRole('heading', { name: 'Qual É a TV?' })).toBeVisible();
  expect(await asked(), 'the other TV shows nothing').toEqual([]);
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);

  await page.evaluate(() =>
    Object.assign((window as unknown as { tvSeen: object }).tvSeen, { name: 'Sala' }),
  );
  await pair.click();
  await sheet.getByRole('textbox').fill('A3F09C');
  await expect(sheet.getByRole('heading', { name: 'TV Pareada' })).toBeVisible();
  await sheet.getByRole('button', { name: 'Pronto' }).click();
  await okButton(page).click();
  await expect.poll(keys).toEqual(['OK']);
  expect(await asked()).toEqual([{ id: 'f1', of: 'n1' }]);
  expect(await link()).toEqual({ n1: SALA.id });

  await page.reload();
  await expect(okButton(page)).toBeEnabled();
  await okButton(page).click();
  await expect.poll(keys).toEqual(['OK']);
  await expect(pair).toHaveCount(0);
  expect(await asked()).toEqual([]);
  expect(await link()).toEqual({ n1: SALA.id });
  expect(registered).toEqual([]);
});

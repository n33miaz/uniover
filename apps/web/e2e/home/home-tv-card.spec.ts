import { Page } from '@playwright/test';
import { GUEST, IdentityMock, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import {
  HOT_STATE,
  MockTv,
  MockTvState,
  TvMock,
  installFakeEventSource,
  mockTvApi,
} from '../tv/tv-mock';
import { TV_LIST_URL } from '../tv-list-url';
import { mockHomeDevices } from './home-devices';
import { barIcon, bringModule } from './open-module';

// The routes of Playwright mock the API and do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const SIZES = [
  { width: 360, height: 640 },
  { width: 390, height: 790 },
  { width: 412, height: 915 },
  { width: 844, height: 390 },
  { width: 1280, height: 800 },
] as const;

const ROOM: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Sala',
  nickname: 'Sala',
  isDefault: true,
  isOwner: true,
  agentSlug: 'pc-teste',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.power_on.v1'],
};
const BEDROOM: MockTv = {
  ...ROOM,
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Quarto',
  nickname: 'Quarto',
  isDefault: false,
  agentSlug: 'pc-quarto',
};

interface Case {
  readonly tvs: MockTv[];
  readonly state?: Partial<MockTvState>;
  readonly guest?: readonly string[];
  readonly view: string;
  readonly buttons: readonly string[];
}
const KEYS = ['Diminuir o volume', 'Aumentar o volume', 'Mudo', 'Início da TV'];
const link = (state: string) => ({ link: { version: 1, state } });
/** What the card may have to show, and the buttons in it then. */
const STATES: Readonly<Record<string, Case>> = {
  on: { tvs: [ROOM], view: 'keys', buttons: ['Desligar a TV', ...KEYS] },
  several: {
    tvs: [ROOM, BEDROOM],
    view: 'keys',
    buttons: ['Sala, trocar de TV', 'Desligar a TV', ...KEYS],
  },
  'long-name': {
    tvs: [{ ...ROOM, nickname: 'Televisão Grande da Sala dos Fundos' }, BEDROOM],
    state: { volume: null },
    view: 'keys',
    buttons: ['Televisão Grande da Sala dos Fundos, trocar de TV', 'Desligar a TV', ...KEYS],
  },
  off: {
    tvs: [ROOM],
    state: { power: 'off', connection: 'hibernating', ...link('tv_off') },
    view: 'off',
    buttons: ['Ligar a TV'],
  },
  unreachable: {
    tvs: [ROOM],
    state: { power: 'unknown', connection: 'disconnected' },
    view: 'off',
    buttons: ['Ligar a TV'],
  },
  standby: {
    tvs: [ROOM],
    state: { power: 'off', ...link('tv_standby') },
    view: 'off',
    buttons: ['Ligar a TV'],
  },
  permission: {
    tvs: [{ ...ROOM, permissionNeeded: true }],
    state: { connection: 'disconnected' },
    view: 'permission',
    buttons: ['Pedir'],
  },
  'pc-off': {
    tvs: [ROOM],
    state: { connection: 'disconnected', agentOnline: false, offlineSince: '2026-10-28T19:24:00Z' },
    view: 'silent',
    buttons: ['Tentar de Novo'],
  },
  away: {
    tvs: [{ ...ROOM, appOnly: true, online: false, agentSlug: null }],
    view: 'away',
    buttons: [],
  },
  'not-paired': { tvs: [ROOM], state: { connection: 'not_paired' }, view: 'away', buttons: [] },
  'no-tv': { tvs: [], state: { agentOnline: false }, view: 'no-tv', buttons: [] },
  'guest-watch': {
    tvs: [ROOM],
    guest: ['module:tv', 'module:training'],
    view: 'watch',
    buttons: [],
  },
};

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  identity.soonModules = [];
  tv = await mockTvApi(context, identity);
  await mockHomeDevices(context, identity, tv, {
    available: true,
    online: true,
    agentId: 'a',
    name: 'Escritório',
    pcs: [{ agentId: 'a', name: 'Escritório', online: true, current: true }],
  });
  // The list is the one of the simulator of the TV, with all it knows of each one.
  await context.unroute(TV_LIST_URL);
  tv.tvs = [ROOM];
  await installFakeEventSource(page);
  // The sheet of the permission was put off in this visit: it would cover the card.
  await page.addInitScript(
    (id) => sessionStorage.setItem('uniover.tv-permission.dismissed', JSON.stringify([id])),
    ROOM.id,
  );
});

const card = (page: Page) => page.locator('article.card.current[data-module="tv"]');
const box = (page: Page) => card(page).locator('app-tv-home-card .box');
const button = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true });

const switcher = (page: Page, name: string) =>
  card(page).getByRole('button', { name: new RegExp(`^${name} ?, trocar de TV$`) });

/** The TV of the list and the state of the TV in use. */
function use({ tvs, state, guest }: Case) {
  tv.tvs = tvs;
  tv.state = { ...HOT_STATE, ...state };
  identity.role = guest ? 'guest' : 'owner';
  identity.guests.length = 0;
  if (guest) identity.guests.push({ ...GUEST, permissions: [...guest] });
}

async function openTvCard(page: Page) {
  await page.goto('/');
  await bringModule(page, 'tv');
  await expect(box(page)).toHaveAttribute('data-view', 'keys');
  await settle(page);
}

async function pictures(page: Page, name: string, { width, height }: (typeof SIZES)[number]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await settle(page);
    await screenshot(
      page,
      `test-results/home-controls/tv-${name}-${width}x${height}-${colorScheme}-${test.info().project.name}.png`,
    );
  }
}

const buttonsOf = (page: Page) =>
  box(page)
    .locator('button')
    .evaluateAll((items) =>
      items.map(
        (item) =>
          item.getAttribute('aria-label') ??
          Array.from(item.querySelectorAll('.name, .title, .does'))
            .map((part) => part.textContent?.trim())
            .join(''),
      ),
    );

test('the keys reach the TV, and neither open the module nor change the card', async ({ page }) => {
  await openTvCard(page);
  for (const name of KEYS) await button(page, name).click();
  await expect.poll(() => tv.keysSent()).toEqual(['VOLUME_DOWN', 'VOLUME_UP', 'MUTE', 'HOME']);
  await expect(page).toHaveURL(/\/$/);
  await expect(card(page)).toBeVisible();
});

test('a volume key that is held repeats, and a swipe that starts on it changes the card', async ({
  page,
}) => {
  await openTvCard(page);
  const plus = (await button(page, 'Aumentar o volume').boundingBox())!;
  const [x, y] = [plus.x + plus.width / 2, plus.y + plus.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect.poll(() => tv.keysSent().length).toBeGreaterThan(2);
  await page.mouse.up();
  await settle(page);
  const sent = tv.keysSent().length;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 200, y + 4, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('article.card.current')).not.toHaveAttribute('data-module', 'tv');
  expect(tv.keysSent().length).toBe(sent);
});

test('the power opens the window of the remote, and the arrows in it are its own', async ({
  page,
}) => {
  await openTvCard(page);
  await button(page, 'Desligar a TV').click();
  const sheet = page.getByRole('dialog', { name: 'Desligar a TV' });
  await expect(sheet).toBeVisible();
  await page.keyboard.press('ArrowRight');
  await expect(card(page)).toBeVisible();
  await sheet.getByRole('button', { name: 'Desligar', exact: true }).click();
  await expect.poll(() => tv.count('/power/off')).toBe(1);
  await expect(sheet).toHaveCount(0);
});

test('the name changes the TV, and the remote opens on the same one', async ({ page }) => {
  tv.tvs = [ROOM, BEDROOM];
  await openTvCard(page);
  await switcher(page, 'Sala').click();
  const list = page.getByRole('dialog', { name: 'Escolher a TV' });
  await expect(list.getByRole('button', { name: 'Conectar' })).toHaveCount(0);
  await list.getByRole('button', { name: /Quarto/ }).click();
  await expect(list).toHaveCount(0);
  await expect(switcher(page, 'Quarto')).toBeFocused();
  await button(page, 'Mudo').click();
  await expect
    .poll(() => tv.requests.filter((r) => r.path === '/keys').at(-1)?.tvId)
    .toBe(BEDROOM.id);
  await card(page).locator('.card-link').click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Quarto');
});

test('a TV that is off is turned on from the card, as in the remote', async ({ page }) => {
  let on!: () => void;
  tv.powerOnGate = new Promise((resolve) => (on = resolve));
  await openTvCard(page);
  use(STATES['off']);
  await page.reload();
  await button(page, 'Ligar a TV').click();
  await expect(box(page)).toContainText('Ligando a TV');
  for (const size of [SIZES[1], SIZES[4]]) {
    await page.setViewportSize(size);
    await pictures(page, 'turning-on', size);
  }
  await button(page, 'Ligar a TV').click({ force: true });
  tv.state = { ...HOT_STATE };
  on();
  await expect(button(page, 'Mudo')).toBeVisible();
  expect(tv.count('/power/on')).toBe(1);
});

test('the TV is asked for nothing while another card is in front, nor twice on the way to the remote', async ({
  page,
}) => {
  const scripts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scripts.push(request.url());
  });
  // The home itself reads the list of TVs, for its icon.
  const asked = () => tv.requests.filter(({ path }) => path !== '/tvs' && path !== '/permission');
  await page.goto('/');
  await bringModule(page, 'pc');
  await settle(page);
  await page.reload();
  await expect(barIcon(page, 'tv')).toBeVisible();
  await settle(page);
  await expect(page.locator('app-tv-home-card')).toHaveCount(0);
  const before = scripts.length;
  tv.requests.length = 0;
  await settle(page);
  expect(asked()).toEqual([]);

  await bringModule(page, 'tv');
  await expect(button(page, 'Mudo')).toBeVisible();
  await expect.poll(() => asked().some(({ path }) => path === '/shortcuts')).toBe(true);
  await settle(page);
  expect(scripts.length).toBeGreaterThan(before);

  tv.requests.length = 0;
  await card(page).locator('.card-link').click();
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await settle(page);
  expect(
    asked()
      .filter(({ path }) => path !== '/presence')
      .map(({ path }) => path),
  ).toEqual([]);

  await page.getByRole('link', { name: 'Voltar ao Início' }).click();
  await expect(button(page, 'Mudo')).toBeVisible();
  await bringModule(page, 'pc');
  await settle(page);
  tv.requests.length = 0;
  await settle(page);
  expect(asked()).toEqual([]);
});

for (const size of [SIZES[1], SIZES[4]]) {
  test(`the windows of the card look as in the remote at ${size.width} x ${size.height}`, async ({
    page,
  }) => {
    tv.tvs = [ROOM, BEDROOM];
    await page.setViewportSize(size);
    await openTvCard(page);
    await switcher(page, 'Sala').click();
    await expect(page.getByRole('dialog', { name: 'Escolher a TV' })).toBeVisible();
    await pictures(page, 'choosing', size);
    await page.keyboard.press('Escape');
    await button(page, 'Desligar a TV').click();
    await expect(page.getByRole('dialog', { name: 'Desligar a TV' })).toBeVisible();
    await pictures(page, 'power', size);
  });
}

test('a TV that this phone controls by itself works in the card without internet', async ({
  context,
  page,
}) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app is an Android WebView');
  await context.addInitScript(
    ({ account, id }) => {
      localStorage.setItem(`uniover.tv.phone.${account}`, JSON.stringify({ n1: id }));
      const keys: string[] = [];
      const status = {
        reachable: true,
        needsPairing: false,
        needsPermission: false,
        power: 'on',
        app: null,
        volume: 31,
      };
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
    { account: OWNER_ID, id: ROOM.id },
  );
  await openTvCard(page);
  await expect(box(page)).toContainText('31');
  await context.setOffline(true);
  await button(page, 'Aumentar o volume').click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { tvKeys: string[] }).tvKeys))
    .toEqual(['VOLUME_UP']);
  expect(tv.keysSent()).toEqual([]);
});

test('a guest sees only what was given, and nothing is refused', async ({ page }) => {
  use({ tvs: [ROOM], guest: ['module:tv', 'tv:control'], view: '', buttons: [] });
  await openTvCard(page);
  // Without the permission to turn it off, the power key leads to the Sleep Mode, as in the remote.
  expect(await buttonsOf(page)).toEqual(['Apagar a tela da TV', ...KEYS]);
  await button(page, 'Mudo').click();
  await expect.poll(() => tv.keysSent()).toEqual(['MUTE']);
  expect(tv.denied).toEqual([]);
});

for (const size of SIZES) {
  test(`every state of the TV keeps the same boxes at ${size.width} x ${size.height}`, async ({
    page,
  }) => {
    test.slow();
    await page.addInitScript(() => {
      const w = window as unknown as { shift: number };
      w.shift = 0;
      if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) return;
      new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          w.shift += (entry as unknown as { value: number }).value;
        }
      }).observe({ type: 'layout-shift', buffered: true });
    });
    await page.setViewportSize(size);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openTvCard(page);
    const boxes = async () =>
      JSON.stringify(
        await Promise.all(
          ['.ico', 'h3', '.controls', '.card-link'].map((part) =>
            card(page).locator(part).boundingBox(),
          ),
        ),
      );
    const first = await boxes();
    for (const [name, state] of Object.entries(STATES)) {
      use(state);
      await page.reload();
      await expect(box(page), name).toHaveAttribute('data-view', state.view);
      await settle(page);
      expect(await buttonsOf(page), name).toEqual(state.buttons);
      await pictures(page, name, size);
      await expectNoA11yViolations(page);
      await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
      await settle(page);
      await expectNoA11yViolations(page);
      expect.soft(await boxes(), name).toBe(first);
      const area = (await card(page).locator('.controls').boundingBox())!;
      for (const part of await box(page).locator('button, .calm p, .tv').all()) {
        const place = (await part.boundingBox())!;
        expect.soft(place.y, `${name}: top`).toBeGreaterThanOrEqual(area.y - 0.5);
        expect
          .soft(place.y + place.height, `${name}: foot`)
          .toBeLessThanOrEqual(area.y + area.height + 0.5);
        expect
          .soft(place.x + place.width, `${name}: side`)
          .toBeLessThanOrEqual(area.x + area.width + 0.5);
      }
      for (const part of ['article.current .card-link', 'app-home-module-bar .bar']) {
        const place = (await page.locator(part).boundingBox())!;
        expect(place.y + place.height, part).toBeLessThanOrEqual(size.height);
      }
      await expectNoHorizontalScroll(page);
      expect.soft(await smallTargets(page), name).toEqual([]);
      expect
        .soft(
          await page.evaluate(() => (window as unknown as { shift: number }).shift),
          `${name}: layout shift`,
        )
        .toBeLessThan(0.01);
    }
  });
}

for (const size of [SIZES[1], SIZES[4]]) {
  test(`before the answer, and without the service or a network, the card of the TV keeps its boxes at ${size.width} x ${size.height}`, async ({
    page,
    context,
  }) => {
    test.slow();
    await page.setViewportSize(size);
    await openTvCard(page);
    const place = () => card(page).locator('.controls').boundingBox();
    const print = (name: string) => pictures(page, name, size);
    const before = await place();
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    const hold = async (route: { fallback(): Promise<void> }) => {
      await held;
      await route.fallback();
    };
    await page.route(TV_LIST_URL, hold);
    await page.route('**/api/v1/tv/state*', hold);
    await page.reload();
    await expect(box(page)).toHaveAttribute('data-view', 'waiting');
    expect(await place()).toEqual(before);
    await print('waiting');
    await page.unroute(TV_LIST_URL);
    answer();
    await expect(box(page)).toHaveAttribute('data-view', 'keys');
    await context.setOffline(true);
    await expect(card(page)).toContainText('Este aparelho está sem internet.');
    expect(await place()).toEqual(before);
    await print('no-network');
    await context.setOffline(false);
    await expect(box(page)).toHaveAttribute('data-view', 'keys');

    await page.route('**/api/v1/tv/**', (route) => route.fulfill({ status: 503, body: '' }));
    await page.route('**/api/v1/pc/status*', (route) => route.fulfill({ status: 503, body: '' }));
    await page.reload();
    await expect(card(page)).toContainText('Sem conexão com o servidor.', { timeout: 45_000 });
    expect(await place()).toEqual(before);
    await print('no-service');
  });
}

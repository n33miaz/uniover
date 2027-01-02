import { Page, Route } from '@playwright/test';
import { GUEST, IdentityMock, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { TV_LIST_URL } from '../tv-list-url';
import { HomePc, mockHomeDevices } from './home-devices';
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

const OFFICE = { agentId: 'a', name: 'Escritório', online: true, current: true };
const LAPTOP = { agentId: 'b', name: 'Notebook da Varanda', online: true, current: false };
const ON: HomePc = {
  available: true,
  online: true,
  agentId: 'a',
  name: 'Escritório',
  capabilities: ['pc.screen.v1', 'pc.files.v1'],
  pcs: [OFFICE],
};
const OFF: HomePc = {
  ...ON,
  online: false,
  capabilities: [],
  pcs: [{ ...OFFICE, online: false }],
};
const SHARED: HomePc = { ...ON, pcs: [{ ...OFFICE, shared: true, scopes: ['control'] }] };
/** What the card may have to show, and what is in it then. */
const STATES: Readonly<Record<string, { pc: HomePc; names: readonly string[]; text?: string }>> = {
  on: { pc: ON, names: ['Mouse', 'Teclado', 'Tela', 'Arquivos', 'Energia'] },
  basic: { pc: { ...ON, capabilities: [] }, names: ['Mouse', 'Teclado', 'Energia'] },
  shared: { pc: SHARED, names: ['Mouse', 'Teclado'] },
  'long-name': {
    pc: { ...ON, name: 'Computador Grande do Escritório dos Fundos' },
    names: ['Mouse', 'Teclado', 'Tela', 'Arquivos', 'Energia'],
  },
  off: { pc: OFF, names: [], text: 'O PC está sem conexão.' },
  'off-helper': {
    pc: { ...OFF, pcs: [...OFF.pcs!, LAPTOP] },
    names: ['Ver Como Ligar'],
    text: 'Notebook da Varanda está conectado',
  },
};

let identity: IdentityMock;
let pc: HomePc;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  identity.soonModules = [];
  pc = await mockHomeDevices(context, identity, await mockTvApi(context, identity), { ...ON });
  await installFakeEventSource(page);
});

const card = (page: Page) => page.locator('article.card.current[data-module="pc"]');
const names = (page: Page) => card(page).locator('.controls .name').allTextContents();

async function openPc(page: Page) {
  await page.goto('/');
  await bringModule(page, 'pc');
  await settle(page);
}

const place = async (page: Page, selector: string) => {
  const box = (await card(page).locator(selector).first().boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2, box };
};

for (const [name, path] of [
  ['Mouse', /\/pc\/mouse$/],
  ['Teclado', /\/pc\/?\?teclado=1$/],
  ['Energia', /\/pc\/energia$/],
] as const) {
  test(`a tap on ${name} opens straight at it`, async ({ page }) => {
    await openPc(page);
    await card(page).getByRole('link', { name }).click();
    await expect(page).toHaveURL(path);
  });
}

test('a tap between two controls does nothing, and one on the icon still opens the module', async ({
  page,
}) => {
  await openPc(page);
  const { box } = await place(page, '.controls .tile');
  await page.mouse.click(box.x + box.width + 4, box.y + box.height / 2);
  await expect(page).toHaveURL(/\/$/);
  await expect(card(page)).toBeVisible();
  const icon = await place(page, '.ico');
  await page.mouse.click(icon.x, icon.y);
  await expect(page).toHaveURL(/\/pc\/?$/);
});

test('a swipe that starts on a control changes the card and opens nothing', async ({ page }) => {
  await openPc(page);
  const { x, y } = await place(page, '.controls .tile');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 170, y + 4, { steps: 8 });
  await page.mouse.up();
  await expect(page.locator('article.card.current')).toHaveAttribute('data-module', 'videos');
  await settle(page);
  await expect(page).toHaveURL(/\/$/);
});

test('the controls work by keyboard, and the arrows still change the card', async ({ page }) => {
  await openPc(page);
  await card(page).getByRole('link', { name: 'Mouse' }).focus();
  await page.keyboard.press('Tab');
  await expect(card(page).getByRole('link', { name: 'Teclado' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('article.card.current')).toHaveAttribute('data-module', 'videos');
  await expect(page.locator('article.card.current .card-link')).toBeFocused();
});

test('the code of the controls comes with the card, and it asks the server for nothing more', async ({
  page,
}) => {
  const scripts: string[] = [];
  page.on('request', (request) => {
    if (request.resourceType() === 'script') scripts.push(request.url());
  });
  await page.goto('/');
  await expect(barIcon(page, 'pc')).toBeVisible();
  await settle(page);
  await expect(page.locator('app-home-pc-controls')).toHaveCount(0);
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/')) asked.push(new URL(request.url()).pathname);
  });
  const before = scripts.length;
  await bringModule(page, 'pc');
  await expect(page.locator('app-home-pc-controls a').first()).toBeVisible();
  expect(scripts.length).toBeGreaterThan(before);
  expect(asked.filter((path) => path.includes('/pc/'))).toEqual([]);
});

test('a guest sees only what was given', async ({ page }) => {
  identity.role = 'guest';
  identity.guests.push({ ...GUEST, permissions: ['module:pc'] });
  await page.goto('/');
  await bringModule(page, 'pc');
  await expect(barIcon(page, 'tv')).toHaveCount(0);
  await expect.poll(() => names(page)).toEqual(['Mouse', 'Teclado', 'Energia']);
});

test('the hint about holding an icon leaves with the first order, and the row keeps its height', async ({
  page,
}) => {
  await openPc(page);
  const row = async () => (await page.locator('.hint').boundingBox())!;
  const before = await row();
  await expect(page.locator('.hint-text')).toHaveCount(1);
  await barIcon(page, 'tv').focus();
  await page.keyboard.press('Shift+ArrowRight');
  await expect(page.locator('.hint-text')).toHaveCount(0);
  expect(await row()).toEqual(before);
  await expect
    .poll(() => identity.preferences[OWNER_ID]?.home?.[0]?.id, 'saved in the account')
    .toBe('training');
  await page.reload();
  await expect(barIcon(page, 'pc')).toBeVisible();
  await expect(page.locator('.hint-text')).toHaveCount(0);
});

for (const size of SIZES) {
  test(`every state of the PC keeps the same boxes at ${size.width} x ${size.height}`, async ({
    page,
  }, info) => {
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
    // The card used last is the one the home opens on: the controls arrive in front of the eye.
    await openPc(page);
    const boxes = async () =>
      JSON.stringify(
        await Promise.all(
          ['.ico', 'h3', '.controls', '.card-link'].map((part) =>
            card(page).locator(part).boundingBox(),
          ),
        ),
      );
    let first: string | null = null;
    for (const [name, state] of Object.entries(STATES)) {
      Object.assign(pc, state.pc);
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await page.reload();
        await expect(card(page).locator('.controls')).toContainText(state.text ?? 'Mouse');
        await settle(page);
        expect(await names(page), name).toEqual(state.names);
        await screenshot(
          page,
          `test-results/home-controls/pc-${name}-${size.width}x${size.height}-${colorScheme}-${info.project.name}.png`,
        );
        first ??= await boxes();
        expect(await boxes(), name).toBe(first);
        const area = (await card(page).locator('.controls').boundingBox())!;
        const inside = '.controls :is(a, p:not(.ui-visually-hidden))';
        for (const part of await card(page).locator(inside).all()) {
          const box = (await part.boundingBox())!;
          expect(box.y, `${name}: top`).toBeGreaterThanOrEqual(area.y - 0.5);
          expect(box.y + box.height, `${name}: foot`).toBeLessThanOrEqual(
            area.y + area.height + 0.5,
          );
          expect(
            await part.evaluate((item) => item.scrollWidth - item.clientWidth),
            `${name}: cut`,
          ).toBeLessThanOrEqual(0);
        }
        for (const part of ['.card-link', 'app-home-module-bar .bar']) {
          const box = (await page
            .locator(part.startsWith('.') ? `article.current ${part}` : part)
            .boundingBox())!;
          expect(box.y + box.height, part).toBeLessThanOrEqual(size.height);
        }
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
        expect(
          await page.evaluate(() => (window as unknown as { shift: number }).shift),
          `${name}: layout shift`,
        ).toBeLessThan(0.01);
      }
    }
  });
}

for (const size of [SIZES[1], SIZES[4]]) {
  test(`before the answer, and without the service or a network, the card says so in the same boxes at ${size.width} x ${size.height}`, async ({
    page,
    context,
  }, info) => {
    test.slow();
    await page.setViewportSize(size);
    await openPc(page);
    const box = () => card(page).locator('.controls').boundingBox();
    const print = async (name: string) => {
      await settle(page);
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
        await screenshot(
          page,
          `test-results/home-controls/pc-${name}-${size.width}x${size.height}-${colorScheme}-${info.project.name}.png`,
        );
      }
    };
    const before = await box();
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    await page.route('**/api/v1/pc/status*', async (route) => {
      await held;
      await route.fallback();
    });
    await page.reload();
    await expect(card(page).locator('.controls .ui-skeleton').first()).toBeVisible();
    expect(await box()).toEqual(before);
    await print('waiting');
    answer();
    await expect(card(page).getByRole('link', { name: 'Mouse' })).toBeVisible();
    await context.setOffline(true);
    await expect(card(page)).toContainText('Este aparelho está sem internet.');
    await expect(card(page).locator('.state')).toHaveCount(0);
    expect(await box()).toEqual(before);
    await print('no-network');
    await context.setOffline(false);
    await expect(card(page).getByRole('link', { name: 'Mouse' })).toBeVisible();

    // What was known goes on through a short drop before the home says that nobody answers.
    const down = (route: Route) => route.fulfill({ status: 503, body: '' });
    await page.route(TV_LIST_URL, down);
    await page.route('**/api/v1/pc/status*', down);
    await page.reload();
    await expect(card(page)).toContainText('Sem conexão com o servidor.', { timeout: 45_000 });
    await expect(card(page).locator('.state')).toHaveCount(0);
    expect(await box()).toEqual(before);
    await print('no-service');
  });
}

import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import {
  MockTv,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

// A API é simulada pelas rotas do Playwright: nenhuma chamada sai para uma TV de verdade.
test.use({ serviceWorkers: 'block' });

const ANDROID: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'TV',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.key.INPUT', 'tv.inputs.v1'],
};
const LIST = {
  inputs: [
    { id: 'tvinput.hdmi1', kind: 'hdmi', number: 1, name: 'Videogame' },
    { id: 'tvinput.hdmi2', kind: 'hdmi', number: 2, name: null },
    { id: 'tvinput.cvbs', kind: 'av', number: null, name: null },
    { id: 'tvinput.dtv', kind: 'antenna', number: null, name: null },
  ],
  current: 'tvinput.hdmi2',
};

let identity: IdentityMock;
let tv: TvMock;
let asked: unknown[];

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  identity.loggedIn = true;
  asked = [];
  await context.route('**/api/v1/tv/inputs/**', async (route) => {
    if (route.request().url().includes('/refresh')) return route.fulfill({ json: LIST });
    asked.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true, latencyMs: 40 } });
  });
  await installFakeEventSource(page);
});

async function openTv(page: Page, capabilities = ANDROID.capabilities, kind = ANDROID.kind) {
  tv.tvs = [{ ...ANDROID, capabilities, kind }];
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await settle(page);
}

for (const size of [
  { width: 320, height: 568 },
  { width: 390, height: 664 },
  { width: 740, height: 360 },
  { width: 1280, height: 800 },
]) {
  test(`chooses an input by name at ${size.width}x${size.height}`, async ({ page }, info) => {
    await page.setViewportSize(size);
    await openTv(page);
    const button = page.locator('app-tv-input-button button');
    await expect(button).toBeInViewport({ ratio: 1 });
    // Nada do controle nem do cabeçalho fica embaixo dele.
    const covered = await button.evaluate((element) => {
      const own = element.getBoundingClientRect();
      return [...document.querySelectorAll('.tv button, .tv a, .tv h1 .title-text')]
        .filter((other) => other !== element)
        .filter((other) => {
          const box = other.getBoundingClientRect();
          return (
            box.width > 0 &&
            box.left < own.right &&
            own.left < box.right &&
            box.top < own.bottom &&
            own.top < box.bottom
          );
        })
        .map((other) => other.getAttribute('aria-label') ?? other.textContent);
    });
    expect(covered).toEqual([]);
    await screenshot(page, info.outputPath(`inputs-button-${size.width}.png`));

    await button.click();
    const sheet = page.getByRole('dialog', { name: 'Entradas da TV' });
    await expect(sheet.getByRole('listitem')).toHaveCount(4);
    await expect(sheet.locator('[aria-current="true"]')).toContainText('HDMI 2');
    await expectNoHorizontalScroll(page);
    await expectNoA11yViolations(page);
    expect(await smallTargets(page)).toEqual([]);
    await screenshot(page, info.outputPath(`inputs-sheet-${size.width}.png`));

    await sheet.getByRole('button', { name: /Videogame/ }).click();
    await expect(sheet).toBeHidden();
    expect(asked).toEqual([{ inputId: 'tvinput.hdmi1' }]);
    await expect(button).toBeFocused();
  });
}

/** Every control the button could touch, and the text of the header. */
const OTHERS =
  '.shortcuts .shortcut, app-directional-ring .ring, .aux, .pill, .round, .head a, .head button';

/** The arrangements of the pills. The label needs one text only: the repository has one language and both modes share it. */
const LAYOUTS = [
  { pillLayout: 'sides', showChannel: true },
  { pillLayout: 'sides', showChannel: false },
  { pillLayout: 'row', showChannel: true },
  { pillLayout: 'row', showChannel: false },
] as const;

for (const size of [
  { width: 320, height: 568 },
  { width: 360, height: 640 },
  { width: 390, height: 664 },
  { width: 412, height: 915 },
  { width: 740, height: 360 },
  { width: 768, height: 1024 },
  { width: 1280, height: 800 },
]) {
  test(`has a place of its own at ${size.width}x${size.height}`, async ({ page }) => {
    await page.setViewportSize(size);
    for (const lists of [true, false]) {
      const capabilities = ANDROID.capabilities.filter((one) => lists || one !== 'tv.inputs.v1');
      for (const prefs of LAYOUTS) {
        tv.layouts[ANDROID.id] = prefs;
        await openTv(page, capabilities);
        await emitSse(page, 'tv.shortcuts', tv.shortcuts);
        await expect(page.locator('.shortcuts .shortcut').first()).toBeVisible();
        const where = `${JSON.stringify(prefs)}, ${lists ? 'list' : 'menu'}`;
        await expect(page.locator('.bottom'), where).toHaveAttribute(
          'data-pills',
          prefs.pillLayout,
        );
        await expect(page.locator('.pill'), where).toHaveCount(prefs.showChannel ? 2 : 1);
        const button = page.locator('app-tv-input-button button');
        await expect(button, where).toHaveText('Entradas');
        const seen = await button.evaluate((element, others) => {
          const rect = (el: Element) => el.getBoundingClientRect();
          const own = rect(element);
          const text = element.querySelector('span')!;
          const row = rect(document.querySelector('.aux-row')!);
          return {
            touched: [...document.querySelectorAll(others)]
              .filter((el) => {
                const box = rect(el);
                return (
                  box.width > 0 &&
                  box.left < own.right &&
                  own.left < box.right &&
                  box.top < own.bottom &&
                  own.top < box.bottom
                );
              })
              .map((el) => el.getAttribute('aria-label') ?? el.className),
            cut: text.scrollWidth - text.clientWidth,
            offCentre: Math.abs((own.left + own.right - row.left - row.right) / 2),
            offMute: Math.abs(own.top - rect(document.querySelector('.aux.mute')!).top),
            height: own.height,
            left: own.left,
            right: window.innerWidth - own.right,
            // The page may be taller than the window with the pills in a row: whole inside the page.
            bottom: document.documentElement.scrollHeight - window.scrollY - own.bottom,
          };
        }, OTHERS);
        expect(seen.touched, where).toEqual([]);
        expect(seen.cut, where).toBeLessThanOrEqual(0);
        expect(seen.offCentre, where).toBeLessThanOrEqual(1);
        expect(seen.offMute, where).toBeLessThanOrEqual(1);
        expect(seen.height, where).toBeCloseTo(44, 0);
        expect(Math.min(seen.left, seen.right, seen.bottom), where).toBeGreaterThanOrEqual(0);
        await button.scrollIntoViewIfNeeded();
        await expect(button, where).toBeInViewport({ ratio: 1 });
        await expectNoHorizontalScroll(page);
      }
    }
  });
}

test('no notice covers the button', async ({ page }) => {
  await openTv(page);
  await emitSse(page, 'tv.state', { ...tv.state, wakeHints: ['replug'] });
  const line = page.locator('.tv-notice.shown');
  await expect(line).toBeVisible();
  const notice = (await line.boundingBox())!;
  const button = (await page.locator('app-tv-input-button button').boundingBox())!;
  expect(notice.y + notice.height).toBeLessThanOrEqual(button.y);
});

test('with no Keyboard key the button stays in the middle', async ({ page }) => {
  await openTv(page, ['tv.remote', 'tv.kind.samsung', 'tv.key.INPUT'], 'samsung');
  await expect(page.locator('.aux.keyboard')).toHaveCount(0);
  const row = (await page.locator('.aux-row').boundingBox())!;
  const button = (await page.locator('app-tv-input-button button').boundingBox())!;
  expect(Math.abs(button.x + button.width / 2 - row.x - row.width / 2)).toBeLessThanOrEqual(1);
  expect(button.y).toBeGreaterThanOrEqual(row.y);
});

test('an older agent keeps the menu of the TV, and the button says so', async ({ page }) => {
  await openTv(page, ['tv.remote', 'tv.kind.samsung', 'tv.key.INPUT']);
  const sent = page.waitForRequest((request) => request.url().includes('/api/v1/tv/keys'));
  await page.getByRole('button', { name: 'Entradas: abrir o menu da TV' }).click();
  expect((await sent).postDataJSON()).toMatchObject({ key: 'INPUT' });
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

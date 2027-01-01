import { Locator, Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { afterFrames, expectNoA11yViolations, settle } from '../screens/screen-helpers';
import {
  MockShortcut,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const NAMES = ['Netflix', 'Configurações', 'YouTube', 'Spotify', 'Twitch', 'Kodi', 'Rádio', 'Mapa'];
const APPS: MockShortcut[] = NAMES.map((tvLabel, index) => ({
  id: `00000000-0000-4000-8000-0000000001${index}0`,
  position: index + 1,
  package: `com.teste.a${index}`,
  tvLabel,
  customLabel: null,
  enabled: true,
  installed: true,
}));

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  identity.loggedIn = true;
  tv.shortcuts = APPS.map((app) => ({ ...app }));
  await installFakeEventSource(page);
});

async function openTv(page: Page, url = '/tv') {
  await page.goto(url);
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('.tv')).toHaveAttribute('data-screen-ready', 'tv');
}

async function openApps(page: Page): Promise<Locator> {
  await openTv(page, '/tv?painel=apps');
  const dialog = page.getByRole('dialog', { name: 'Apps da TV' });
  await expect(dialog.locator('.row')).toHaveCount(NAMES.length);
  await settle(page);
  return dialog;
}

const top = (locator: Locator) =>
  locator.evaluate((element) => element.getBoundingClientRect().top);

for (const width of [360, 390, 412]) {
  test(`no name of the apps list breaks inside a word at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    const dialog = await openApps(page);
    const lines = await dialog.locator('.name').evaluateAll((all) =>
      all.map((name) => {
        const range = document.createRange();
        range.selectNodeContents(name);
        const tops = [...range.getClientRects()].map((rect) => Math.round(rect.top));
        return `${name.textContent?.trim()}: ${new Set(tops).size}`;
      }),
    );
    // Todos os nomes têm uma palavra só: inteira, ela ocupa uma linha.
    expect(lines).toEqual(NAMES.map((name) => `${name}: 1`));
    await expectNoHorizontalScroll(page);
  });
}

test('the search field of the apps stays in place while the list gets shorter', async ({
  page,
}) => {
  const dialog = await openApps(page);
  const field = dialog.getByRole('searchbox');
  const before = await top(field);
  await field.fill('spot');
  await expect(dialog.locator('.row')).toHaveCount(1);
  await settle(page);
  expect(Math.abs((await top(field)) - before)).toBeLessThanOrEqual(1);
  await field.fill('zzz');
  await expect(dialog.getByText('Nenhum app encontrado para essa busca.')).toBeVisible();
  await settle(page);
  expect(Math.abs((await top(field)) - before)).toBeLessThanOrEqual(1);
  await expectNoA11yViolations(page);
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`an app that changes place slides, and not with reduced motion (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    const dialog = await openApps(page);
    // Guarda cada animação pedida para uma linha: a pergunta não depende de quando o teste olha.
    await page.evaluate(() => {
      const moved: string[] = [];
      (window as unknown as { moved: string[] }).moved = moved;
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (...args) {
        if (this instanceof HTMLElement && this.dataset['row']) moved.push(this.dataset['row']);
        return animate.apply(this, args);
      };
    });
    await dialog.getByRole('button', { name: 'Descer Netflix' }).click();
    await expect(dialog.locator('.name').first()).toHaveText('Configurações');
    await afterFrames(page);
    const moved = await page.evaluate(() => (window as unknown as { moved: string[] }).moved);
    expect(moved.sort()).toEqual(reducedMotion === 'reduce' ? [] : [APPS[0].id, APPS[1].id].sort());
  });

  test(`the status panel fades in, and not with reduced motion (${reducedMotion})`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    await openTv(page);
    await page.evaluate(() => {
      const ran: string[] = [];
      (window as unknown as { ran: string[] }).ran = ran;
      document.addEventListener('transitionrun', (event) => {
        if ((event.target as Element).matches('app-status-indicator .panel'))
          ran.push(event.propertyName);
      });
    });
    const trigger = page.getByRole('button', { name: /^Estado do controle:/ });
    await trigger.click();
    await expect(page.locator('app-status-indicator .panel')).toBeVisible();
    await afterFrames(page);
    const ran = await page.evaluate(() => (window as unknown as { ran: string[] }).ran);
    expect(ran.includes('opacity')).toBe(reducedMotion === 'no-preference');
    await trigger.click();
    await expect(page.locator('app-status-indicator .panel')).toHaveCount(0);
  });
}

for (const width of [320, 360, 412]) {
  test(`the row of shortcuts keeps its height without any app at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await openTv(page);
    const row = page.locator('app-tv-shortcut-row .top');
    const height = () => row.evaluate((element) => element.getBoundingClientRect().height);
    const full = await height();
    tv.shortcuts = [];
    await emitSse(page, 'tv.shortcuts', []);
    await expect(page.getByRole('button', { name: 'Buscar Apps da TV' })).toBeVisible();
    expect(await height()).toBe(full);
    await expectNoA11yViolations(page);
  });
}

test('a sheet is lighter than the cards in it in the dark theme', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await openTv(page);
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  const menu = page.getByRole('dialog', { name: 'Mais opções' });
  const background = (selector: string) =>
    menu
      .locator(selector)
      .first()
      .evaluate((element) => getComputedStyle(element).backgroundColor);
  expect(await background('.card')).toBe('rgb(30, 40, 32)');
  expect(await background('.ui-group')).toBe('rgb(24, 31, 26)');
  await settle(page);
  await expectNoA11yViolations(page);
});

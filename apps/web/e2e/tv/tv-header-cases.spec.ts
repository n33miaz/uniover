import { Locator, Page } from '@playwright/test';
import { GUEST, IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, waitForTvStream } from './tv-mock';

test.use({ serviceWorkers: 'block' });
const LONG_NAME = 'Casa da praia - sala';

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function openTv(page: Page) {
  await signIn(page);
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await settle(page);
}

async function openTvAsGuest(page: Page) {
  identity.guests.push({
    id: '00000000-0000-4000-8000-000000000051',
    displayName: GUEST.displayName,
    email: GUEST.email,
    password: GUEST.password,
    createdAt: '2026-10-19T15:00:00Z',
    disabledAt: null,
  });
  identity.role = 'guest';
  identity.loggedIn = true;
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await settle(page);
}

async function reloadWith(page: Page, prefs: Record<string, unknown>) {
  await page.evaluate((value) => {
    const accountId = localStorage.getItem('uniover.account-id');
    if (!accountId) throw new Error('Conta de teste sem identidade local');
    localStorage.setItem(
      `uniover.tv.prefs.v2.${encodeURIComponent(accountId)}`,
      JSON.stringify(value),
    );
  }, prefs);
  await page.reload();
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  await settle(page);
}

const header = (page: Page) => page.locator('.tv > header.head');
const backLink = (page: Page) => header(page).getByRole('link', { name: 'Voltar ao Início' });
const menuButton = (page: Page) => header(page).getByRole('button', { name: 'Mais opções' });
const powerButton = (page: Page) => header(page).getByRole('button', { name: 'Desligar a TV' });
const statusDot = (page: Page) =>
  header(page).getByRole('button', { name: /^Estado do controle:/ });
const settingsButton = (page: Page) => header(page).getByRole('link', { name: 'Configurações' });

async function box(locator: Locator) {
  const found = await locator.boundingBox();
  expect(found, 'elemento sem caixa na tela').not.toBeNull();
  return found!;
}

async function expectTitleCentered(page: Page) {
  const viewport = await page.evaluate(() => window.innerWidth);
  const title = await box(header(page).locator('h1'));
  expect(Math.abs(title.x + title.width / 2 - viewport / 2), 'centro do nome').toBeLessThanOrEqual(
    2,
  );
  const text = await box(header(page).locator('.title-text'));
  expect(
    Math.abs(text.x + text.width / 2 - viewport / 2),
    'centro do texto do nome, seja qual for o que há ao lado',
  ).toBeLessThanOrEqual(2);

  const head = await box(header(page));
  const back = await box(backLink(page));
  const menu = await box(menuButton(page));
  const dot = await box(statusDot(page));
  const power = await box(powerButton(page));
  expect(Math.abs(back.x - head.x), 'a seta na ponta esquerda').toBeLessThanOrEqual(1);
  expect(Math.abs(menu.y - back.y), 'o menu na mesma linha da seta').toBeLessThanOrEqual(1);
  expect(menu.x - (back.x + back.width), 'o menu logo depois da seta').toBeGreaterThanOrEqual(-0.5);
  expect(menu.x - (back.x + back.width), 'e encostado nela').toBeLessThanOrEqual(1);
  expect(menu.x + menu.width, 'o menu não encosta no nome').toBeLessThanOrEqual(title.x + 0.5);
  expect(dot.x, 'o ponto fica depois do nome').toBeGreaterThanOrEqual(title.x + title.width - 0.5);
  expect(
    power.x - (dot.x + dot.width),
    'o ponto colado à esquerda do desligar',
  ).toBeGreaterThanOrEqual(-0.5);
  expect(power.x - (dot.x + dot.width), 'e perto dele').toBeLessThanOrEqual(8);
  expect(
    Math.abs(dot.y + dot.height / 2 - (power.y + power.height / 2)),
    'o ponto e o desligar no mesmo eixo',
  ).toBeLessThanOrEqual(1);
  expect(
    Math.abs(power.x + power.width - (head.x + head.width)),
    'o desligar na ponta direita',
  ).toBeLessThanOrEqual(1);
  expect(dot.x + dot.width, 'o ponto cabe na tela').toBeLessThanOrEqual(viewport);
  await expect(statusDot(page)).toBeVisible();
}

async function titleMetrics(page: Page) {
  return header(page)
    .locator('.title-text')
    .evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const lines = new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
      return {
        lines,
        overflowsWidth: el.scrollWidth > el.clientWidth + 1,
        headingHeight: el.closest('h1')!.getBoundingClientRect().height,
      };
    });
}

async function expectTitleContained(page: Page) {
  const found = await titleMetrics(page);
  expect(found.overflowsWidth, 'o nome não passa da largura da coluna').toBe(false);
  expect(found.headingHeight, 'o nome cabe nos 44 px do cabeçalho').toBeLessThanOrEqual(44.5);
  return found;
}

test.describe('cabeçalho da convidada: o mesmo topo do dono, sem engrenagem', () => {
  test('a seta, os três pontos (sem fundo) e o desligar são alvos de 44 px; não há botão de configurações', async ({
    page,
  }, info) => {
    await openTvAsGuest(page);
    await expect(settingsButton(page)).toHaveCount(0);
    await expect(header(page).locator('app-gear-icon')).toHaveCount(0);
    const back = header(page).getByRole('link', { name: 'Voltar ao Início' });
    await expect(back).toHaveAttribute('href', '/');

    for (const target of [back, menuButton(page), powerButton(page)]) {
      const size = await box(target);
      expect(size.width).toBeCloseTo(44, 0);
      expect(size.height).toBeCloseTo(44, 0);
    }
    const style = (target: Locator) =>
      target.evaluate((el) => {
        const css = getComputedStyle(el);
        return {
          border: css.borderTopColor,
          width: css.borderTopWidth,
          background: css.backgroundColor,
          radius: css.borderTopLeftRadius,
        };
      });
    expect(await style(back)).toEqual(await style(powerButton(page)));
    expect(await style(menuButton(page))).toEqual({
      ...(await style(powerButton(page))),
      border: 'rgba(0, 0, 0, 0)',
      background: 'rgba(0, 0, 0, 0)',
    });
    await expectTitleCentered(page);

    await screenshot(page, `test-results/tv-header-guest-${info.project.name}.png`);
  });

  test('o nome fica no meio da tela, curto, médio ou longo, com o ponto e o desligar à direita', async ({
    page,
  }, info) => {
    await openTvAsGuest(page);
    for (const [size, name] of [
      ['short', 'TV'],
      ['medium', 'Sala de TV'],
      ['long', LONG_NAME],
    ] as const) {
      await reloadWith(page, { name });
      await expect(header(page).getByRole('heading', { level: 1 })).toHaveText(name);
      await expectTitleCentered(page);
      await expectTitleContained(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page), name).toEqual([]);
      await screenshot(page, `test-results/tv-header-name-${size}-guest-${info.project.name}.png`);
    }
  });

  test('a seta volta à Início, de onde se chega às Configurações', async ({ page }) => {
    await openTvAsGuest(page);
    await page.getByRole('link', { name: 'Voltar ao Início' }).click();
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('article[data-module="tv"]')).toBeVisible();
  });

  test('o dono também não tem botão de configurações no controle', async ({ page }) => {
    await openTv(page);
    await expect(backLink(page)).toBeVisible();
    await expect(settingsButton(page)).toHaveCount(0);
  });

  for (const scheme of ['light', 'dark'] as const) {
    test(`sem violações de acessibilidade e com alvos de 44 px no tema ${scheme}`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await openTvAsGuest(page);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page), 'todos os alvos do topo têm 44 px').toEqual([]);
      await screenshot(page, `test-results/tv-header-guest-${scheme}-${info.project.name}.png`);
    });
  }

  test('em paisagem curta o topo continua inteiro, com o nome no meio e sem rolagem horizontal', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await openTvAsGuest(page);
    await expectTitleCentered(page);
    await expectNoHorizontalScroll(page);
  });
});

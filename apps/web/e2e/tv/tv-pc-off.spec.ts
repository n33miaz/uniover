import AxeBuilder from '@axe-core/playwright';
import { Page } from '@playwright/test';
import { OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import {
  HOT_STATE,
  MockTvState,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const PC_OFF: MockTvState = {
  ...HOT_STATE,
  agentOnline: false,
  connection: 'disconnected',
  volume: null,
  offlineSince: '2026-10-28T22:24:00Z',
};

let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  tv = await mockTvApi(context, await mockIdentityApi(context));
  await installFakeEventSource(page);
});

async function openTv(page: Page, state: MockTvState) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.locator('.home-topbar')).toBeVisible();
  await page.goto('/tv');
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', HOT_STATE);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('.shortcuts .shortcut').first()).toBeVisible();
  tv.state = state;
  if (state !== HOT_STATE) await emitSse(page, 'tv.state', state);
}

const notice = (page: Page) => page.locator('.tv-notice.shown');
const control = (page: Page) => page.locator('app-tv-control');
const key = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const reads = () => tv.requests.filter((r) => r.method === 'GET' && r.path === '/state').length;
const spins = (page: Page) =>
  page
    .locator('.ring')
    .evaluate(
      (ring) =>
        ring
          .getAnimations({ subtree: true })
          .filter((a) => (a as CSSAnimation).animationName?.endsWith('retry-spin')).length,
    );

async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  const serious = violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
  expect(
    serious.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`),
  ).toEqual([]);
}

test('PC desligado: o aviso tem respiro em cima e embaixo, e o controle não sai do lugar', async ({
  page,
}, info) => {
  await openTv(page, HOT_STATE);
  const before = (await control(page).boundingBox())!;
  tv.state = PC_OFF;
  await emitSse(page, 'tv.state', PC_OFF);
  await expect(notice(page).locator('.label')).toHaveText('Falha ao Conectar');
  await expect(notice(page)).toHaveCSS('transform', 'none'); // já entrou
  const head = (await page.locator('.head').boundingBox())!;
  const band = (await notice(page).boundingBox())!;
  const after = (await control(page).boundingBox())!;
  const above = band.y - (head.y + head.height);
  const below = after.y - (band.y + band.height);
  expect(above).toBeCloseTo(8, 0);
  expect(below).toBeCloseTo(above, 0);
  expect(after).toEqual(before);

  await expect(control(page)).toHaveCSS('opacity', '0.62');
  await expect(control(page)).toHaveCSS('filter', 'grayscale(1)');
  await expect(key(page, 'Mudo')).toHaveCSS('outline-style', 'dashed');
  await expect(key(page, 'Mudo')).toHaveCSS('outline-width', '1px');
  await expect(key(page, 'Mudo')).toHaveCSS('outline-offset', '-1px');
  await expect(key(page, 'Desligar a TV')).toBeDisabled();
  await expectNoHorizontalScroll(page);
  await expectNoSeriousViolations(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await expectNoSeriousViolations(page);
  await page.emulateMedia({ colorScheme: 'light' });
  await screenshot(page, `test-results/tv-pc-off-${info.project.name}.png`);
});

test('PC desligado: cinco toques seguidos dão uma volta na borda e um pedido, e nada é enviado', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openTv(page, PC_OFF);
  await expect(notice(page)).toBeVisible();
  const before = reads();
  await page.evaluate(() => {
    for (const name of ['Mudo', 'Para cima', 'Aumentar o volume', 'Voltar', 'Teclado'])
      document.querySelector<HTMLElement>(`app-tv-control [aria-label="${name}"]`)!.click();
  });
  await expect.poll(() => spins(page)).toBe(1);
  await expect.poll(reads).toBe(before + 1);
  await expect.poll(() => spins(page)).toBe(0);
  expect(reads()).toBe(before + 1);
  expect(tv.requests.filter((r) => r.path.startsWith('/keys'))).toEqual([]);
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Com o PC de volta, o toque seguinte lê o estado e o controle volta ao normal.
  tv.state = { ...HOT_STATE };
  await key(page, 'OK').click();
  await expect(notice(page)).toHaveCount(0);
  await expect(control(page)).toHaveCSS('opacity', '1');
  await expect(key(page, 'Mudo')).toHaveCSS('outline-style', 'none');
});

test('com menos movimento não há volta, e o toque seguinte ainda vale', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openTv(page, PC_OFF);
  const before = reads();
  await key(page, 'OK').click();
  await expect.poll(reads).toBe(before + 1);
  expect(await spins(page)).toBe(0);
  await expect(page.locator('.ring')).not.toHaveClass(/\bspin\b/);
  await notice(page).getByRole('button', { name: 'Tentar', exact: true }).click();
  await expect.poll(reads).toBe(before + 2);
});

test('TV ligando: o aviso conta sem ação, e as teclas cinza seguem mandando', async ({ page }) => {
  await openTv(page, { ...HOT_STATE, connection: 'waking' });
  await expect(notice(page).locator('.label')).toHaveText('Ligando');
  await expect(notice(page).getByRole('button')).toHaveCount(0);
  await expect(notice(page).locator('.run')).toHaveCount(1);
  await expect(control(page)).toHaveCSS('opacity', '0.55');
  await expect(key(page, 'Mudo')).toHaveCSS('outline-style', 'none');
  await expect(key(page, 'Mudo')).toBeEnabled();
  await expectNoSeriousViolations(page);
});

test('sem rede: as teclas desativadas não somam o próprio esmaecido ao do controle', async ({
  page,
  context,
}) => {
  await openTv(page, HOT_STATE);
  await context.setOffline(true);
  await expect(notice(page).locator('.label')).toHaveText('Sem Conexão');
  await expect(control(page)).toHaveCSS('opacity', '0.55');
  for (const name of ['Mudo', 'Para cima', 'Aumentar o volume']) {
    await expect(key(page, name)).toBeDisabled();
    await expect(key(page, name)).toHaveCSS('opacity', '1');
  }
  await expect(page.locator('.shortcuts .shortcut').first()).toHaveCSS('opacity', '1');
  await context.setOffline(false);
  await expect(key(page, 'Mudo')).toBeEnabled();
});

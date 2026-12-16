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
  sseUrls,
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
  await expect.poll(() => sseUrls(page)).toEqual(['/api/v1/tv/events']);
  await emitSse(page, 'tv.state', HOT_STATE);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('.shortcuts .shortcut').first()).toBeVisible();
  tv.state = state;
  if (state !== HOT_STATE) await emitSse(page, 'tv.state', state);
}

const strip = (page: Page) => page.locator('app-tv-status-strip');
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

test('PC desligado: a faixa fica colada ao cabeçalho e ao controle, sem empurrar mais que a altura dela', async ({
  page,
}, info) => {
  await openTv(page, HOT_STATE);
  const before = (await control(page).boundingBox())!;
  tv.state = PC_OFF;
  await emitSse(page, 'tv.state', PC_OFF);
  await expect(strip(page).getByText('PC desligado')).toBeVisible();
  const head = (await page.locator('.head').boundingBox())!;
  const band = (await strip(page).boundingBox())!;
  const after = (await control(page).boundingBox())!;
  expect(Math.abs(band.y - (head.y + head.height))).toBeLessThanOrEqual(0.5);
  expect(Math.abs(after.y - (band.y + band.height))).toBeLessThanOrEqual(0.5);
  expect(after.y - before.y).toBeLessThanOrEqual(band.height + 0.5);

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
  await expect(strip(page)).toBeVisible();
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
  await expect(strip(page)).toHaveCount(0);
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
  await strip(page).getByRole('button', { name: 'Tentar de Novo' }).click();
  await expect.poll(reads).toBe(before + 2);
});

test('TV ligando: a faixa avisa sem ação, e as teclas cinza seguem mandando', async ({ page }) => {
  await openTv(page, { ...HOT_STATE, connection: 'waking' });
  await expect(strip(page).getByText('TV ligando')).toBeVisible();
  await expect(strip(page).getByRole('button')).toHaveCount(0);
  await expect(strip(page).locator('.line')).toHaveCount(1);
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
  await expect(strip(page).getByText(/^Sem rede\. Visto às \d{2}:\d{2}$/)).toBeVisible();
  await expect(control(page)).toHaveCSS('opacity', '0.55');
  for (const name of ['Mudo', 'Para cima', 'Aumentar o volume']) {
    await expect(key(page, name)).toBeDisabled();
    await expect(key(page, name)).toHaveCSS('opacity', '1');
  }
  await expect(page.locator('.shortcuts .shortcut').first()).toHaveCSS('opacity', '1');
  await context.setOffline(false);
  await expect(key(page, 'Mudo')).toBeEnabled();
});

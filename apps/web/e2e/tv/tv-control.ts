import AxeBuilder from '@axe-core/playwright';
import { Locator, Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import {
  HOT_STATE,
  MockTvState,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

export let identity: IdentityMock;
export let tv: TvMock;

/** Registra o preparo comum; chamar no topo de cada arquivo de teste do controle. */
export function setupTvControl() {
  // A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ context, page }) => {
    identity = await mockIdentityApi(context);
    tv = await mockTvApi(context, identity);
    await installFakeEventSource(page);
    // Números e touchpad são opcionais (Personalizar) e começam desligados; este arquivo prova as três páginas do palco,
    // então liga os dois para a conta que entrar, sem pisar em escolhas que um teste já tenha gravado.
    await page.addInitScript(() => {
      const accountId = localStorage.getItem('uniover.account-id');
      if (!accountId) return;
      const key = `uniover.tv.prefs.v2.${encodeURIComponent(accountId)}`;
      if (localStorage.getItem(key) === null) {
        localStorage.setItem(key, JSON.stringify({ showNumbers: true, showTouchpad: true }));
      }
    });
  });
}

export async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Entra, abre /tv e entrega o instantâneo que a API manda ao abrir o fluxo (estado e atalhos). */
export async function openTv(page: Page, path = '/tv') {
  await signIn(page);
  await page.goto(path);
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
}

export function seriousViolations(violations: { id: string; impact?: string | null }[]) {
  return violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

export async function expectNoSeriousViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(seriousViolations(violations as never)).toEqual([]);
}

export const button = (root: Page | Locator, name: string) =>
  root.getByRole('button', { name, exact: true });
export const keyboardDialog = (page: Page) => page.getByRole('dialog', { name: 'Teclado' });
export const keyboardField = (page: Page) => page.getByLabel('Texto para a TV');

/**
 * Espera as animações e transições que têm fim acabarem (o painel sobe e os azulejos entram em escalonado): axe e print
 * só valem com tudo parado, porque a opacidade a meio caminho muda o contraste medido e o desenho.
 */
export async function settleMotion(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

export async function openKeyboard(page: Page) {
  await button(page, 'Teclado').click();
  await expect(keyboardDialog(page)).toBeVisible();
  await expect(keyboardField(page)).toBeVisible();
}

export const sendState = (page: Page, change: Partial<MockTvState>) =>
  emitSse(page, 'tv.state', { ...HOT_STATE, ...change });

/**
 * Espera os pedidos que a página já disparou chegarem ao mock. A rota registra cada pedido assim que ele chega, na ordem
 * em que a página os fez, então a volta de um pedido novo garante que os anteriores já estão registrados. É o que
 * permite afirmar que algo NÃO foi enviado depois de avançar o relógio, sem esperar tempo de verdade.
 */
export async function flushRequests(page: Page) {
  await page.evaluate(() => fetch('/api/v1/tv/fence').then(() => undefined));
}

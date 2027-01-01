import { join } from 'node:path';
import { Locator, Page, TestInfo } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { ShoppingMock, mockShoppingApi } from './shopping-mock';

/** Onde vão os prints (quem roda o teste aponta uma pasta); sem a variável, ficam em `test-results`. */
const SHOTS = process.env['SHOPPING_SHOTS'] ?? 'test-results';

export let identity: IdentityMock;
export let shopping: ShoppingMock;

export {
  OWNER,
  expect,
  expectNoA11yViolations,
  expectNoHorizontalScroll,
  smallTargets,
  settle,
  test,
};

/** Each spec file calls this: a hook at the top of a shared module only reaches the first file that imports it. */
export function setUpShopping() {
  // A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
  test.use({ serviceWorkers: 'block' });

  test.beforeEach(async ({ context, page }) => {
    identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    shopping = await mockShoppingApi(context, identity);
    await mockTvApi(context, identity);
    await installFakeEventSource(page);
  });
}

/** Um print só no iPhone 12 (o alvo do dono), tema claro. */
export async function shot(page: Page, testInfo: TestInfo, name: string) {
  if (testInfo.project.name !== 'iphone-12') return;
  await settle(page);
  await screenshot(page, join(SHOTS, `compras-${name}-iphone-12.png`));
}

export const listField = (page: Page) => page.getByRole('textbox', { name: 'Adicionar à lista' });
export const entryField = (page: Page) => page.getByRole('textbox', { name: 'Item e preço' });
export const line = (page: Page, name: string) =>
  page.locator('li.row:not(.leaving)', {
    has: page.locator('.ui-row-title', { hasText: new RegExp(`^${name}$`) }),
  });
export const pick = (page: Page, name: string) => line(page, name).locator('button.pick');

/** O botão de uma linha: o nome dele é a ação seguida de quem ela atinge (este trecho só o leitor de tela ouve). */
export const rowButton = (page: Page, action: string, target: string) =>
  page.getByRole('button', { name: new RegExp(`^${action}\\s*: ${target}$`) });

export async function openList(page: Page) {
  await page.goto('/compras/lista');
  await expect(listField(page)).toBeVisible();
  await settle(page);
}

/** Põe na lista o que foi digitado; `shown` é o nome como a lista o mostra ("2 pão francês" vira "Pão francês"). */
export async function add(page: Page, typed: string, shown = typed) {
  await listField(page).fill(typed);
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await expect(page.locator('.ui-row-title', { hasText: shown })).toBeVisible();
}

export async function put(page: Page, text: string) {
  await entryField(page).fill(text);
  await entryField(page).press('Enter');
}

/** Tudo o que a tela gravou já chegou ao servidor (o recado de "salvando" sumiu e a fila esvaziou). */
export async function synced(page: Page) {
  await expect(page.locator('.sync')).toBeEmpty();
}

/** O servidor já tem uma lista e, se pedido, uma compra em andamento com metade no carrinho. */
export function seedShopping(open: boolean) {
  const names = ['Leite', 'Pão francês', 'Detergente', 'Banana', 'Café', 'Sabonete'];
  names.forEach((name, at) => {
    shopping.put('product', `p${at}`, { name, section: '', unit: null, deleted: false });
    shopping.put('listItem', `l${at}`, {
      productId: `p${at}`,
      quantity: 1,
      needed: true,
      deleted: false,
    });
  });
  if (!open) return;
  shopping.put('purchase', 'open', {
    status: 'open',
    fromList: true,
    startedAt: '2026-11-12T12:00:00Z',
    budget: 60,
    deleted: false,
  });
  names.forEach((_, at) =>
    shopping.put('purchaseItem', `i${at}`, {
      purchaseId: 'open',
      productId: `p${at}`,
      quantity: 1,
      unitPrice: at < 3 ? 5.49 : null,
      regularPrice: at === 0 ? 6.99 : null,
      picked: at < 3,
      deleted: false,
    }),
  );
}

export const boxOf = async (target: Locator) => (await target.boundingBox())!;

/** O que toda tela do módulo cumpre: alvos de 44 px, nada do axe e nada de lado. */
export async function expectStandard(page: Page) {
  await settle(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
}

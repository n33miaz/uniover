import {
  add,
  expect,
  expectNoA11yViolations,
  expectNoHorizontalScroll,
  identity,
  line,
  openList,
  pick,
  put,
  rowButton,
  settle,
  setUpShopping,
  shopping,
  shot,
  smallTargets,
  synced,
  test,
} from './shopping-helpers';

setUpShopping();

test.describe('Compras: a entrada', () => {
  test('três caminhos grandes e Detalhes, um toque cada', async ({ page }, testInfo) => {
    await page.goto('/compras');
    const paths = page.locator('a.path');
    await expect(paths).toHaveCount(2);
    await expect(paths.nth(0)).toContainText('Lista');
    await expect(paths.nth(1)).toContainText('Mercado Agora');
    await expect(page.getByRole('link', { name: /Histórico/ })).toBeVisible();
    await expect(page.getByRole('link', { name: /Detalhes/ })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await shot(page, testInfo, 'entrada');

    await paths.nth(0).click();
    await expect(page).toHaveURL(/\/compras\/lista$/);
  });
});

test.describe('Compras: da lista ao mercado', () => {
  test('a lista por corredor, o mercado com o campo único e a compra fechada no histórico', async ({
    page,
  }, testInfo) => {
    await openList(page);
    await add(page, 'Leite');
    await add(page, '2 pão francês', 'Pão francês');
    await add(page, 'Detergente');
    await expect(page.locator('h2.ui-section-label')).toHaveText([
      'Padaria',
      'Laticínios e frios',
      'Limpeza',
    ]);
    await synced(page);
    await expectNoHorizontalScroll(page);
    await shot(page, testInfo, 'lista');

    await page.getByRole('button', { name: 'Ir ao Mercado com a Lista' }).click();
    await expect(page).toHaveURL(/\/compras\/mercado$/);
    await expect(page.locator('li.row')).toHaveCount(3);
    await synced(page);

    await pick(page, 'Leite').click();
    await expect(pick(page, 'Leite')).toHaveAttribute('aria-pressed', 'true');
    await put(page, 'arroz 2x 12,90');
    await synced(page);
    await expect(page.locator('.total strong')).toContainText('25,80');
    await synced(page);
    const rice = shopping
      .rows('purchaseItem')
      .find(
        (row) =>
          shopping.rows('product').find((p) => p.id === row.payload['productId'])?.payload[
            'name'
          ] === 'Arroz',
      );
    expect(rice?.payload).toMatchObject({ quantity: 2, unitPrice: 12.9, picked: true });

    // O preço pela folha, com a promoção "leve 3 pague 2".
    await line(page, 'Detergente').locator('button.price').click();
    const sheet = page.locator('dialog[open]');
    await sheet
      .getByLabel('Preço da etiqueta')
      .or(sheet.locator('#shopping-sheet-price'))
      .fill('3,00');
    await sheet.getByRole('button', { name: 'Leve 3 pague 2' }).click();
    await expect(sheet).toContainText('Sai R$ 2,00 cada');
    await sheet.getByRole('button', { name: 'Guardar' }).click();
    await expect(line(page, 'Detergente').locator('button.price')).toContainText('2,00');

    await page.getByRole('button', { name: 'Terminei' }).click();
    await page.getByLabel('Loja').fill('Mercado da esquina');
    await page.getByRole('button', { name: 'Fechar a Compra' }).click();
    await expect(page).toHaveURL(/\/compras\/historico$/);
    const trip = page.locator('button.trip', { hasText: 'Mercado da esquina' });
    await expect(trip).toContainText('25,80');
    await trip.click();
    await expect(page.locator('.lines')).toContainText('Arroz');
    await expectNoHorizontalScroll(page);
    await shot(page, testInfo, 'historico');
  });

  test('começar do zero deixa a lista de fora', async ({ page }) => {
    await openList(page);
    await add(page, 'Leite');
    await synced(page);
    await page.goto('/compras/mercado');
    await page.getByRole('button', { name: /^Começar do Zero/ }).click();
    await expect(page.getByText('Carrinho Vazio')).toBeVisible();
    await put(page, 'café 15,90');
    await expect(page.locator('li.row')).toHaveCount(1);
    await synced(page);
    expect(shopping.rows('purchase')[0].payload['fromList']).toBe(false);
  });

  test('sem sinal dá para abrir a compra e marcar; quando o sinal volta, tudo vai para uma compra só', async ({
    context,
    page,
  }) => {
    await openList(page);
    await add(page, 'Leite');
    await add(page, 'Pão');
    await synced(page);

    // Com o service worker bloqueado no teste, a tela do mercado é carregada antes de o sinal cair (no app de verdade
    // ela já está no aparelho).
    await page.getByRole('button', { name: 'Voltar às Compras' }).click();
    await page.getByRole('link', { name: /Mercado Agora/ }).click();
    await expect(page.getByRole('button', { name: /^Usar a Lista/ })).toBeVisible();
    await context.setOffline(true);
    identity.offline = true;
    await page.getByRole('button', { name: /^Usar a Lista/ }).click();
    await expect(page.getByText('Sem sinal')).toBeVisible();
    await expect(page.getByText('Guardado no aparelho. Vai quando o sinal voltar.')).toBeVisible();
    await pick(page, 'Leite').click();
    await expect(pick(page, 'Leite')).toHaveAttribute('aria-pressed', 'true');
    expect(shopping.rows('purchase')).toHaveLength(0);

    identity.offline = false;
    await context.setOffline(false);
    await synced(page);

    await expect(page.getByText('Guardado no aparelho')).toHaveCount(0);
    await expect(pick(page, 'Leite')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('li.row')).toHaveCount(2);
    expect(shopping.rows('purchase')).toHaveLength(1);
    expect(
      shopping
        .rows('purchaseItem')
        .map((row) => row.payload['picked'])
        .sort(),
    ).toEqual([false, true]);
  });

  test('o que o servidor recusa é desfeito na tela e a pessoa é avisada', async ({ page }) => {
    await openList(page);
    await add(page, 'Leite');
    await synced(page);

    shopping.refuseKind = 'listItem';
    await rowButton(page, 'Já Tenho', 'Leite').click();

    const notice = page.getByRole('alert');
    await expect(notice).toContainText(
      'Uma mudança não foi aceita e foi desfeita. Confira a lista.',
    );
    await expect(page.locator('.ui-row-title')).toHaveText(['Leite']);
    await notice.getByRole('button', { name: 'Entendi' }).click();
    await expect(page.getByRole('alert')).toHaveCount(0);
  });
});

test('sem sinal, a compra passada volta para a lista; com o sinal de volta, cada item está lá uma vez', async ({
  context,
  page,
}, testInfo) => {
  const bought = [
    { name: 'Arroz', unit: null, quantity: 2 },
    { name: 'Leite', unit: null, quantity: 6 },
    { name: 'Banana', unit: 'kg', quantity: 1.37 },
  ];
  shopping.put('purchase', 'past', {
    status: 'closed',
    store: 'Mercado da esquina',
    totalPaid: 40,
    closedAt: '2026-11-12T13:00:00Z',
    deleted: false,
  });
  bought.forEach(({ name, unit, quantity }, at) => {
    shopping.put('product', `p${at}`, { name, section: '', unit, deleted: false });
    shopping.put('purchaseItem', `i${at}`, {
      purchaseId: 'past',
      productId: `p${at}`,
      quantity,
      unitPrice: 4,
      picked: true,
      deleted: false,
    });
  });
  // O leite já está na lista, com a quantidade que a pessoa escolheu.
  shopping.put('listItem', 'l1', { productId: 'p1', quantity: 1, needed: true, deleted: false });
  const needed = () =>
    shopping
      .rows('listItem')
      .filter((row) => row.payload['needed'] === true)
      .map((row) => [row.payload['productId'], row.payload['quantity']])
      .sort();

  await page.goto('/compras/historico');
  await page.locator('button.trip').click();
  const again = page.locator('app-shopping-buy-again');
  const put = again.getByRole('button', { name: 'Pôr na Lista' });
  await expect(put).toBeVisible();
  await synced(page);
  await context.setOffline(true);
  identity.offline = true;

  await put.dblclick();
  await expect(again.getByRole('status')).toHaveText('2 entraram · 1 já estava');
  await expectNoHorizontalScroll(page);
  await settle(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
  await shot(page, testInfo, 'historico-na-lista');
  await again.getByRole('button', { name: 'Desfazer' }).click();
  await expect(again.getByRole('status')).toBeEmpty();
  await put.click();
  await expect(again.getByRole('status')).toHaveText('2 entraram · 1 já estava');
  expect(shopping.batches).toEqual([]);

  identity.offline = false;
  await context.setOffline(false);
  await expect.poll(needed).toEqual([
    ['p0', 2],
    ['p1', 1],
    ['p2', 1],
  ]);
  await synced(page);
  await openList(page);
  await expect(page.locator('li.item')).toHaveCount(3);
  expect(shopping.rows('listItem')).toHaveLength(3);
});

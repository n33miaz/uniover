import { join } from 'node:path';
import { Locator, Page, TestInfo } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { ShoppingMock, mockShoppingApi } from './shopping-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** Onde vão os prints (quem roda o teste aponta uma pasta); sem a variável, ficam em `test-results`. */
const SHOTS = process.env['SHOPPING_SHOTS'] ?? 'test-results';

let identity: IdentityMock;
let shopping: ShoppingMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  shopping = await mockShoppingApi(context, identity);
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

/** Um print só no iPhone 12 (o alvo do dono), tema claro. */
async function shot(page: Page, testInfo: TestInfo, name: string) {
  if (testInfo.project.name !== 'iphone-12') return;
  await settle(page);
  await screenshot(page, join(SHOTS, `compras-${name}-iphone-12.png`));
}

const listField = (page: Page) => page.getByRole('textbox', { name: 'Adicionar à lista' });
const entryField = (page: Page) => page.getByRole('textbox', { name: 'Item e preço' });
const line = (page: Page, name: string) =>
  page.locator('li.row:not(.leaving)', {
    has: page.locator('.ui-row-title', { hasText: new RegExp(`^${name}$`) }),
  });
const pick = (page: Page, name: string) => line(page, name).locator('button.pick');

/** O botão de uma linha: o nome dele é a ação seguida de quem ela atinge (este trecho só o leitor de tela ouve). */
const rowButton = (page: Page, action: string, target: string) =>
  page.getByRole('button', { name: new RegExp(`^${action}\\s*: ${target}$`) });

async function openList(page: Page) {
  await page.goto('/compras/lista');
  await expect(listField(page)).toBeVisible();
  await settle(page);
}

/** Põe na lista o que foi digitado; `shown` é o nome como a lista o mostra ("2 pão francês" vira "Pão francês"). */
async function add(page: Page, typed: string, shown = typed) {
  await listField(page).fill(typed);
  await page.getByRole('button', { name: 'Adicionar', exact: true }).click();
  await expect(page.locator('.ui-row-title', { hasText: shown })).toBeVisible();
}

async function put(page: Page, text: string) {
  await entryField(page).fill(text);
  await entryField(page).press('Enter');
}

/** Tudo o que a tela gravou já chegou ao servidor (o recado de "salvando" sumiu e a fila esvaziou). */
async function synced(page: Page) {
  await expect(page.locator('.sync')).toBeEmpty();
}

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

test.describe('Compras: Detalhes', () => {
  test('quem criou o grupo adiciona e tira pessoas e gera o convite com QR', async ({
    page,
  }, testInfo) => {
    await page.goto('/compras/detalhes');
    const members = page.locator('.members').locator('.ui-row-title');
    await expect(members).toHaveText(['Neemias', 'Raphael']);
    await rowButton(page, 'Adicionar', 'Carla').click();
    await expect(members).toHaveText(['Neemias', 'Raphael', 'Carla']);
    await rowButton(page, 'Tirar', 'Raphael').click();
    await expect(page.getByText('Tirar Raphael do grupo?')).toBeVisible();
    expect(shopping.memberCalls).toEqual(['add:u-carla']);
    await page.getByRole('button', { name: 'Tirar do Grupo' }).click();
    await expect(members).toHaveText(['Neemias', 'Carla']);
    expect(shopping.memberCalls).toEqual(['add:u-carla', 'remove:u-raphael']);

    await page.getByRole('button', { name: 'Gerar Convite' }).click();
    await expect(page.getByRole('img', { name: 'QR do convite para as Compras' })).toBeVisible();
    await page.locator('.invite').scrollIntoViewIfNeeded();
    expect(shopping.invites).toHaveLength(1);
    await expectNoHorizontalScroll(page);
    await shot(page, testInfo, 'detalhes');

    await page.getByRole('button', { name: 'Cancelar Convite' }).click();
    await expect(page.getByRole('button', { name: 'Gerar Convite' })).toBeVisible();
    expect(shopping.invites[0].revoked).toBe(true);
  });

  test('o link do convite leva para dentro das Compras', async ({ page }) => {
    shopping.invites.push({
      id: 'inv-9',
      token: 'convite-valido-000000000000000000',
      revoked: false,
    });
    await page.goto('/compras/convite#convite-valido-000000000000000000');
    await expect(page).toHaveURL(/\/compras$/);
  });

  test('quem abre o link sem ter entrado passa pelo login e entra no grupo com o mesmo convite', async ({
    page,
  }) => {
    identity.loggedIn = false;
    const token = 'convite-de-quem-nao-entrou-000000000';
    shopping.invites.push({ id: 'inv-8', token, revoked: false });
    const accepted: string[] = [];
    page.on('request', (request) => {
      if (request.url().endsWith('/group/invites/accept')) {
        accepted.push((request.postDataJSON() as { token: string }).token);
      }
    });

    // Todo endereço por que a aba passa: só o link colado leva o segredo.
    const visited: string[] = [];
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) visited.push(frame.url());
    });

    await page.goto(`/compras/convite#${token}`);
    await expect(page).toHaveURL(/\/entrar/);
    expect(page.url()).not.toContain(token);
    expect(new URL(page.url()).searchParams.get('next')).toBe('/compras/convite');
    await page.getByLabel('E-mail').fill(OWNER.email);
    await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
    await page.getByRole('button', { name: 'Entrar', exact: true }).click();

    await expect(page).toHaveURL(/\/compras$/);
    expect(accepted).toEqual([token]);
    expect(page.url()).not.toContain(token);
    // O navegador anuncia o link colado (às vezes duas vezes) antes de a tela o limpar; daí em diante, nenhum o leva.
    const cleaned = visited.findIndex((url) => !url.includes(token));
    expect(cleaned).toBeGreaterThan(0);
    expect(
      visited.slice(0, cleaned).every((url) => url.endsWith(`/compras/convite#${token}`)),
    ).toBe(true);
    expect(visited.slice(cleaned).filter((url) => url.includes(token))).toEqual([]);
    expect(await page.evaluate(() => JSON.stringify(sessionStorage))).not.toContain(token);
    expect(await page.evaluate(() => location.hash)).toBe('');
  });

  test('quem só participa vê as pessoas e pode sair, com um segundo toque', async ({ page }) => {
    shopping.people = [
      { userId: 'u-raphael', name: 'Raphael', isOwner: true, isMember: true },
      { userId: 'u1', name: 'Neemias', isOwner: false, isMember: true },
    ];
    await page.goto('/compras/detalhes');

    await expect(page.locator('.members').locator('.ui-row-title')).toHaveText([
      'Raphael',
      'Neemias',
    ]);
    await expect(page.getByRole('button', { name: /^Tirar/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Gerar Convite' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Sair do Grupo' }).click();
    expect(shopping.memberCalls).toEqual([]);
    await page.getByRole('button', { name: 'Sair mesmo? Toque de novo' }).click();
    await expect(page.locator('.members').locator('.ui-row-title')).toHaveText(['Neemias']);
    expect(shopping.memberCalls).toEqual(['leave']);
  });
});

/**
 * Teclado virtual simulado: o Playwright não abre teclado, então a página ganha um `visualViewport` falso, cuja altura
 * é a da janela menos o que o teclado cobre (é como o Safari do iPhone informa o teclado: a janela não encolhe).
 */
const KEYBOARD = 300;

test('no mercado, com o teclado aberto, o campo e as sugestões ficam inteiros acima dele', async ({
  page,
}, testInfo) => {
  await page.addInitScript(() => {
    let covered = 0;
    const target = new EventTarget();
    Object.defineProperties(target, {
      height: { get: () => window.innerHeight - covered },
      offsetTop: { value: 0 },
    });
    Object.defineProperty(window, 'visualViewport', { value: target, configurable: true });
    (window as unknown as Record<string, unknown>)['__cover'] = (px: number) => {
      covered = px;
      target.dispatchEvent(new Event('resize'));
    };
  });
  shopping.advice = {
    available: true,
    reason: null,
    bestDay: '2026-11-14',
    free: { salaryKnown: true, freeCents: 84250 },
  };
  await openList(page);
  for (const name of ['Leite', 'Pão', 'Banana', 'Feijão', 'Café']) await add(page, name);
  await synced(page);
  await page.goto('/compras/mercado');
  await page.getByRole('button', { name: /^Usar a Lista/ }).click();
  await pick(page, 'Banana').click();
  await put(page, 'arroz 2x 12,90');
  await synced(page);
  await expect(page.locator('.cart li.row')).toHaveCount(2);
  await expect(page.locator('.total strong')).toContainText('25,80');

  await entryField(page).focus();
  await entryField(page).fill('lei');
  await page.evaluate(
    (px) => (window as never as { __cover(px: number): void }).__cover(px),
    KEYBOARD,
  );
  await expect
    .poll(() =>
      page.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--kb-inset'),
      ),
    )
    .toBe(`${KEYBOARD}px`);

  const viewport = page.viewportSize()!;
  const keyboardTop = viewport.height - KEYBOARD;
  for (const target of [
    page.locator('form.ui-action-bar'),
    entryField(page),
    page.getByRole('button', { name: 'Adicionar', exact: true }),
    page.locator('.chips').getByRole('button', { name: 'Leite', exact: true }),
  ]) {
    const box = (await target.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(keyboardTop + 0.5);
  }
  await expectNoHorizontalScroll(page);
  await shot(page, testInfo, 'mercado');
});

test.describe('Compras: voltar ao app', () => {
  /** O app volta do segundo plano: a página fica oculta e depois à vista de novo, como o navegador faz. */
  const comeBack = (page: Page) =>
    page.evaluate(() => {
      const set = (value: string) => {
        Object.defineProperty(document, 'visibilityState', { value, configurable: true });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      set('hidden');
      set('visible');
    });

  test('a lista segue na tela e o envio que cai na volta é refeito em silêncio, sem pedir para tentar de novo', async ({
    context,
    page,
  }) => {
    await openList(page);
    await add(page, 'Leite');
    await synced(page);

    // Sem sinal, a pessoa põe mais um item e fecha o app; o sinal volta enquanto ele está em segundo plano.
    await context.setOffline(true);
    identity.offline = true;
    await add(page, 'Pão');
    await expect(page.getByText('Sem sinal')).toBeVisible();

    // O primeiro envio depois da volta sai numa conexão que o sistema já derrubou.
    let dropped = 0;
    await page.route('**/api/v1/shopping/operations', (route) => {
      if (route.request().method() === 'POST' && dropped === 0) {
        dropped++;
        return route.abort('internetdisconnected');
      }
      return route.fallback();
    });
    // Guarda se o botão de tentar de novo chegou a aparecer, nem que por um instante.
    await page.evaluate(() => {
      const win = window as unknown as Record<string, unknown>;
      win['sawRetry'] = false;
      new MutationObserver(() => {
        if (document.body.textContent?.includes('Tentar Enviar de Novo')) win['sawRetry'] = true;
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });

    await comeBack(page);
    identity.offline = false;
    await context.setOffline(false);

    await expect.poll(() => dropped).toBe(1);
    await expect(page.locator('.ui-row-title', { hasText: 'Leite' })).toBeVisible();
    await expect(page.locator('.ui-row-title', { hasText: 'Pão' })).toBeVisible();
    await expect(page.locator('.sync')).toBeEmpty({ timeout: 15_000 });
    expect(
      await page.evaluate(() => (window as unknown as Record<string, unknown>)['sawRetry']),
    ).toBe(false);
    expect(shopping.rows('product').map((row) => row.payload['name'])).toContain('Pão');
  });
});

/** O servidor já tem uma lista e, se pedido, uma compra em andamento com metade no carrinho. */
function seedShopping(open: boolean) {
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

const boxOf = async (target: Locator) => (await target.boundingBox())!;

/** O que toda tela do módulo cumpre: alvos de 44 px, nada do axe e nada de lado. */
async function expectStandard(page: Page) {
  await settle(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
}

test.describe('Compras: o padrão das telas', () => {
  test.beforeEach(({ page }) => page.emulateMedia({ reducedMotion: 'reduce' }));

  for (const width of [360, 390]) {
    test(`os títulos dos cartões grandes cabem dentro deles em ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 664 });
      for (const [path, last] of [
        ['/compras', 'Mercado Agora'],
        ['/compras/mercado', 'Começar do Zero'],
      ]) {
        await page.goto(path);
        const title = page.locator('.path .title', { hasText: last });
        await expect(title).toBeVisible();
        const room = await title.evaluate((element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          const card = element.closest('.path')!;
          const inside =
            card.getBoundingClientRect().right - parseFloat(getComputedStyle(card).paddingRight);
          return inside - range.getBoundingClientRect().right;
        });
        expect(room).toBeGreaterThanOrEqual(-1);
      }
    });
  }

  test('a lista: alvos de 44 px, e o último item fica acima da barra com as sugestões', async ({
    page,
  }) => {
    seedShopping(false);
    await openList(page);
    await expect(page.locator('li.item')).toHaveCount(6);
    await expectStandard(page);
    await listField(page).fill('lei');
    await expect(page.locator('.ui-action-bar .chip').first()).toBeVisible();
    await expectStandard(page);
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    const last = await boxOf(page.locator('li.item').last());
    const bar = await boxOf(page.locator('form.ui-action-bar'));
    expect(last.y + last.height).toBeLessThanOrEqual(bar.y);
  });

  test('a folha do item mostra a categoria dele, e tirar da lista fica só na linha', async ({
    page,
  }) => {
    seedShopping(false);
    await openList(page);
    await page.locator('button.open', { hasText: 'Sabonete' }).click();
    const chosen = page.locator('dialog .chip[aria-pressed="true"]');
    await expect(chosen).toHaveText(/Higiene/);
    await expect(chosen).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole('button', { name: 'Tirar da Lista' })).toHaveCount(0);
    await expectStandard(page);
  });

  test('a categoria do item segue à vista quando o navegador revela o foco com atraso', async ({
    page,
  }) => {
    seedShopping(false);
    await openList(page);
    await page.locator('button.open', { hasText: 'Sabonete' }).click();
    const chosen = page.locator('dialog .chip[aria-pressed="true"]');
    await expect(chosen).toHaveText(/Higiene/);
    await expect(chosen).toBeFocused();
    await settle(page);
    // O WebKit rola até o elemento focado num temporizador próprio, que pode vir depois de a folha centrar a fileira.
    await page.evaluate(() =>
      document.activeElement!.scrollIntoView({ block: 'nearest', inline: 'nearest' }),
    );
    await expect(chosen).toBeInViewport({ ratio: 1 });
  });

  test('o mercado: o teto não cobre o total, e o valor errado avisa ao lado do campo', async ({
    page,
  }) => {
    seedShopping(true);
    await page.goto('/compras/mercado');
    await expect(page.locator('li.row')).toHaveCount(6);
    await expectStandard(page);

    await page.locator('button.budget').click();
    await expect(page.getByRole('textbox', { name: 'Teto' })).toBeFocused();
    const total = await boxOf(page.locator('.total strong'));
    const field = await boxOf(page.getByRole('textbox', { name: 'Teto' }));
    expect(field.y).toBeGreaterThanOrEqual(total.y + total.height);
    await page.getByRole('textbox', { name: 'Teto' }).fill('60');
    await page.getByRole('button', { name: 'Guardar' }).click();

    await page.getByRole('button', { name: 'Terminei' }).click();
    await expect(page.getByRole('button', { name: 'Fechar a Compra' })).toBeInViewport({
      ratio: 1,
    });
    await expect(page.locator('.ui-btn.primary')).toHaveCount(1);
    await page.getByLabel('Total pago').fill('abc');
    await page.getByRole('button', { name: 'Fechar a Compra' }).click();
    await expect(page.getByRole('alert')).toBeInViewport({ ratio: 1 });
    await expectStandard(page);
  });

  test('uma compra comprida: "Terminei" está à mão no começo e no fim da lista', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 664 });
    seedShopping(true);
    for (let index = 0; index < 20; index++) {
      shopping.put('product', `long${index}`, {
        name: `Item ${index}`,
        section: '',
        unit: null,
        deleted: false,
      });
      shopping.put('purchaseItem', `long${index}`, {
        ...shopping.rows('purchaseItem')[0].payload,
        productId: `long${index}`,
      });
    }
    await page.goto('/compras/mercado');
    await expect(page.locator('li.row')).toHaveCount(26);
    const done = page.getByRole('button', { name: 'Terminei' });
    await expect(done).toBeInViewport({ ratio: 1 });
    await page.locator('li.row').last().scrollIntoViewIfNeeded();
    await expect(done).toBeInViewport({ ratio: 1 });
    await expectStandard(page);
    await done.click();
    await expect(page.getByRole('button', { name: 'Fechar a Compra' })).toBeInViewport({
      ratio: 1,
    });
    await expect(done).toHaveCount(0);
  });

  test('o mercado em 360 px: um total de milhares fica inteiro ao lado ou acima do teto', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 664 });
    seedShopping(true);
    shopping.put('purchaseItem', 'i0', {
      ...shopping.rows('purchaseItem')[0].payload,
      unitPrice: 9876.48,
      regularPrice: null,
    });
    await page.goto('/compras/mercado');
    const total = page.locator('.total strong');
    await expect(total).toContainText('9.887,46');
    const [value, budget] = [await boxOf(total), await boxOf(page.locator('button.budget'))];
    const text = await total.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      return range.getBoundingClientRect().right;
    });
    expect(text <= budget.x || value.y + value.height <= budget.y).toBe(true);
    await expectStandard(page);
  });

  test('o mercado em 360 px: o conselho fica em linhas inteiras quando já há teto', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 360, height: 664 });
    seedShopping(true);
    shopping.advice = {
      available: true,
      reason: null,
      bestDay: '2026-11-14',
      free: { salaryKnown: true, freeCents: 84250 },
    };
    await page.goto('/compras/mercado');
    const day = page.getByText('Melhor dia para comprar');
    await expect(day).toBeVisible();
    await settle(page);
    expect((await boxOf(day)).height).toBeLessThan(24);
  });

  test('o estado do envio aparece sem empurrar a tela', async ({ context, page }) => {
    seedShopping(true);
    await page.goto('/compras/mercado');
    await expect(page.locator('li.row')).toHaveCount(6);
    const before = await boxOf(page.locator('.totals'));
    await context.setOffline(true);
    identity.offline = true;
    await pick(page, 'Banana').click();
    await expect(page.getByText('Sem sinal')).toBeVisible();
    expect((await boxOf(page.locator('.totals'))).y).toBe(before.y);
    const chip = await boxOf(page.getByText('Sem sinal'));
    expect(chip.y).toBeGreaterThanOrEqual(0);
    expect(chip.y + chip.height).toBeLessThanOrEqual(before.y);
  });

  test('o histórico vazio leva ao mercado', async ({ page }) => {
    await page.goto('/compras/historico');
    await expect(page.getByText('Nenhuma Compra Ainda')).toBeVisible();
    await expectStandard(page);
    await page.locator('.empty').getByRole('link', { name: 'Mercado Agora' }).click();
    await expect(page).toHaveURL(/\/compras\/mercado$/);
  });

  test('Detalhes: alvos de 44 px, com o convite à vista', async ({ page }) => {
    await page.goto('/compras/detalhes');
    await page.getByRole('button', { name: 'Gerar Convite' }).click();
    await expect(page.getByRole('img', { name: 'QR do convite para as Compras' })).toBeVisible();
    // As pessoas e o convite usam a mesma largura.
    expect((await boxOf(page.locator('.members'))).width).toBe(
      (await boxOf(page.locator('.invite'))).width,
    );
    // A marca "Admin" cabe dentro do botão, na linha do nome dele.
    const link = page.getByRole('link', { name: /Contas e Acessos/ });
    const [button, tag] = [await boxOf(link), await boxOf(link.locator('app-admin-mark'))];
    expect(Math.abs(tag.y + tag.height / 2 - (button.y + button.height / 2))).toBeLessThan(3);
    await expectStandard(page);
  });

  test('o convite recusado: o aviso e o botão não se encostam', async ({ page }) => {
    await page.goto('/compras/convite#convite-que-ninguem-criou-0000000');
    const alert = await boxOf(page.getByRole('alert'));
    const home = await boxOf(page.getByRole('link', { name: 'Ir para o Início' }));
    expect(home.y - (alert.y + alert.height)).toBeGreaterThanOrEqual(8);
    await expectStandard(page);
  });
});

/** Quanto a linha ainda ocupa no último instante da saída, com a animação parada ali. */
async function heightAtExit(page: Page, leave: () => Promise<void>): Promise<number> {
  await page.evaluate(() => {
    const win = window as unknown as Record<string, unknown>;
    win['exitHeight'] = null;
    document.addEventListener('animationstart', (event) => {
      if (event.animationName !== 'ui-collapse-out' || win['exitHeight'] !== null) return;
      const row = event.target as HTMLElement;
      const exit = row.getAnimations()[0];
      exit.pause();
      exit.currentTime = Number(exit.effect!.getComputedTiming().endTime) - 0.01;
      win['exitHeight'] = row.getBoundingClientRect().height;
      exit.play();
    });
  });
  await leave();
  const height = () =>
    page.evaluate(() => (window as unknown as Record<string, number | null>)['exitHeight']);
  await expect.poll(height).not.toBeNull();
  return (await height())!;
}

test('Compras: a linha que sai do mercado e a pessoa que sai do grupo recolhem até o fim', async ({
  page,
}) => {
  seedShopping(true);
  await page.goto('/compras/mercado');
  await expect(page.locator('li.row')).toHaveCount(6);
  expect(await heightAtExit(page, () => pick(page, 'Banana').click())).toBeLessThan(4);

  await page.goto('/compras/detalhes');
  await rowButton(page, 'Tirar', 'Raphael').click();
  const remove = page.getByRole('button', { name: 'Tirar do Grupo' });
  await expect(remove).toBeVisible();
  expect(await heightAtExit(page, () => remove.click())).toBeLessThan(4);
});

test('Compras: o item que sai da lista recolhe, e com menos movimento some na hora', async ({
  page,
}) => {
  seedShopping(false);
  await openList(page);
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as Record<string, unknown>)['motions'] = seen;
    document.addEventListener('animationstart', (event) => seen.push(event.animationName));
  });
  const motions = () =>
    page.evaluate(() => (window as unknown as Record<string, string[]>)['motions']);
  await rowButton(page, 'Já Tenho', 'Leite').click();
  await expect(page.locator('li.item')).toHaveCount(5);
  expect(await motions()).toContain('ui-collapse-out');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    (window as unknown as Record<string, string[]>)['motions'].length = 0;
  });
  await rowButton(page, 'Já Tenho', 'Banana').click();
  await expect(page.locator('li.item')).toHaveCount(4);
  expect(await motions()).toEqual([]);
});

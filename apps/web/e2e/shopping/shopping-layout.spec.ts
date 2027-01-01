import { Locator, Page } from '@playwright/test';
import {
  boxOf,
  expect,
  expectNoA11yViolations,
  expectNoHorizontalScroll,
  expectStandard,
  pick,
  seedShopping,
  shopping,
  test,
} from './shopping-helpers';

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

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`Detalhes em 360 px: cada texto inteiro, numa linha só, ${colorScheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width: 360, height: 664 });
      await page.goto('/compras/detalhes');
      await expect(page.getByRole('link', { name: 'Compartilhar' })).toBeVisible();
      await settle(page);
      for (const text of await page.locator('.members .ui-row-text > span').all()) {
        expect((await boxOf(text)).height).toBeLessThan(28);
        expect(await text.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
      }
      await expectStandard(page);
    });
  }

  test('o convite recusado: o aviso e o botão não se encostam', async ({ page }) => {
    await page.goto('/compras/convite#convite-que-ninguem-criou-0000000');
    const alert = await boxOf(page.getByRole('alert'));
    const home = await boxOf(page.getByRole('link', { name: 'Ir para o Início' }));
    expect(home.y - (alert.y + alert.height)).toBeGreaterThanOrEqual(8);
    await expectStandard(page);
  });
});

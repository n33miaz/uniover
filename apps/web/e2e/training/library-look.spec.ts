import { Locator, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { openMap } from './body-map-kit';
import {
  chooseMuscle,
  openTraining,
  startTraining,
  waitForCatalog,
} from './support/training-pages';
import { SEED_EXERCISE_IDS } from './support/training-seed';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** Exercícios, rotinas e progresso com as mesmas peças do resto do app, na mão de quem segura o telefone. */

const boxOf = async (target: Locator) => (await target.boundingBox())!;

/** Sem rolagem para o lado, sem violação do axe e com todo alvo de 44 px. */
async function expectSound(page: Page) {
  await settle(page);
  await expectNoHorizontalScroll(page);
  await expectNoA11yViolations(page);
  expect(await smallTargets(page)).toEqual([]);
}

/** As animações com fim que correm agora (o brilho da espera não conta). */
const moving = (page: Page) =>
  page.evaluate(
    () =>
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .length,
  );

const SIZES = [
  { width: 360, height: 640 },
  { width: 390, height: 664 },
] as const;

test.describe('catálogo', () => {
  const filter = (page: Page, name: RegExp) =>
    page.locator('.filters').getByRole('button', { name });

  test('grupo e equipamento abrem a folha, dizem o que está em uso e "Todos" tira', async ({
    page,
    context,
  }) => {
    await startTraining(context, page);
    await openTraining(page, '/treino/exercicios');
    await waitForCatalog(page);
    const before = await boxOf(page.locator('.list'));

    await filter(page, /^Filtrar por grupo muscular/).click();
    const groups = page.getByRole('dialog', { name: 'Grupo Muscular' });
    await expect(groups.getByRole('button', { name: 'Todos', pressed: true })).toBeVisible();
    await groups.getByRole('button', { name: 'Peito', exact: true }).click();
    await expect(groups).toHaveCount(0);
    await expect(filter(page, /grupo muscular: Peito/)).toHaveText('Peito');
    await expect(filter(page, /grupo muscular: Peito/)).toBeFocused();
    await expect(page).toHaveURL(/group=chest/);

    await filter(page, /^Equipamento/).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Halteres', exact: true }).click();
    await expect(filter(page, /^Equipamento: Halteres/)).toHaveText('Halteres');
    await expect(page.getByText('3 exercícios')).toBeVisible();
    // Filtrar não empurra a lista.
    expect((await boxOf(page.locator('.list'))).y).toBe(before.y);

    await filter(page, /^Equipamento/).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Todos', exact: true }).click();
    await expect(filter(page, /^Equipamento$/)).toBeVisible();
    await expect(page).not.toHaveURL(/equipment=/);
  });

  test('a busca e os filtros seguem sob o cabeçalho com a lista rolada', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await startTraining(context, page, { extra: 40 });
    await openTraining(page, '/treino/exercicios');
    await waitForCatalog(page);
    await page.evaluate(() => window.scrollTo(0, 1200));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(900);
    const header = await boxOf(page.locator('app-page-top-bar'));
    for (const target of [page.getByRole('searchbox'), page.locator('.filters')]) {
      const box = await boxOf(target);
      expect(box.y).toBeGreaterThanOrEqual(header.y + header.height - 1);
      expect(box.y + box.height).toBeLessThan(190);
      // Nenhuma linha passa por cima.
      expect(
        await target.evaluate((node) => {
          const { left, top, width, height } = node.getBoundingClientRect();
          return node.contains(document.elementFromPoint(left + width / 4, top + height / 2));
        }),
      ).toBe(true);
    }
  });

  test('o foco do teclado nunca para atrás da busca presa', async ({ page, context }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await startTraining(context, page, { extra: 40 });
    await openTraining(page, '/treino/exercicios');
    await waitForCatalog(page);
    const rows = page.locator('.list .ui-row');
    await rows.nth(20).focus();
    for (let step = 0; step < 8; step++) await page.keyboard.press('Shift+Tab');
    await expect(rows.nth(12)).toBeFocused();
    const tools = await boxOf(page.locator('.tools'));
    expect((await boxOf(rows.nth(12))).y).toBeGreaterThanOrEqual(tools.y + tools.height - 1);
  });

  test('com menos movimento a folha de filtro abre parada', async ({ page, context }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await startTraining(context, page);
    await openTraining(page, '/treino/exercicios');
    await waitForCatalog(page);
    await filter(page, /^Equipamento/).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(await moving(page)).toBe(0);
  });
});

test.describe('ficha, formulário e mapa', () => {
  test('editar e apagar o exercício próprio ficam nos três pontos', async ({ page, context }) => {
    await startTraining(context, page);
    await openTraining(page, '/treino/exercicios/novo');
    await page.getByLabel('Nome').fill('Remada articulada');
    await chooseMuscle(page, 'Meio das costas');
    await page.getByRole('button', { name: 'Salvar Exercício' }).click();
    await expect(page.getByRole('heading', { name: 'Remada articulada' })).toBeVisible();

    await page.getByRole('button', { name: 'Mais opções' }).click();
    const menu = page.getByRole('dialog', { name: 'Opções' });
    await expect(menu.getByRole('button')).toHaveText([
      'Editar Exercício',
      'Apagar Exercício',
      'Fechar',
    ]);
    await menu.getByRole('button', { name: 'Apagar Exercício' }).click();
    const ask = page.getByRole('dialog', { name: 'Apagar Exercício' });
    await expect(ask).toContainText('Ele some da lista de todos os seus aparelhos.');
    await ask.getByRole('button', { name: 'Manter' }).click();
    await expect(ask).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Remada articulada' })).toBeVisible();

    // O exercício do catálogo não tem o que editar: sem três pontos.
    await openTraining(page, `/treino/exercicios/${SEED_EXERCISE_IDS.plank}`);
    await expect(page.getByRole('heading', { name: 'Prancha isométrica' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mais opções' })).toHaveCount(0);
  });

  test('o equipamento abre a folha e o tipo de registro é a pílula que desliza', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await startTraining(context, page);
    await openTraining(page, '/treino/exercicios/novo');
    await page.getByRole('button', { name: /^Equipamento: Barra/ }).click();
    const sheet = page.getByRole('dialog', { name: 'Equipamento' });
    await sheet.getByRole('button', { name: 'Máquina', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Equipamento: Máquina' })).toBeVisible();

    const kind = page.getByRole('group', { name: 'Tipo de registro' });
    const track = kind.locator('.slide-switch');
    await expect(track).toHaveCSS('--slide-index', '0');
    await kind.getByRole('radio', { name: 'Tempo' }).check();
    await expect(track).toHaveCSS('--slide-index', '2');
    // Cada opção cabe numa linha, inteira.
    for (const label of await kind.locator('.option-label').all()) {
      expect(await label.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
      expect((await boxOf(label)).height).toBeLessThan(24);
    }
  });

  test('a pergunta de saída toma o lugar dos botões: uma ação principal só', async ({
    page,
    context,
  }) => {
    await startTraining(context, page);
    await openTraining(page, '/treino/exercicios/novo');
    await page.getByLabel('Nome').fill('Remada');
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.getByRole('alert').getByText('Sair sem salvar?')).toBeVisible();
    await expect(page.locator('.primary:visible')).toHaveText(['Continuar Editando']);
    await page.getByRole('button', { name: 'Continuar Editando' }).click();
    await expect(page.locator('.primary:visible')).toHaveText(['Salvar Exercício']);
  });

  test('frente e costas são a pílula que desliza, também pelo teclado', async ({
    page,
    context,
  }) => {
    await startTraining(context, page);
    await openMap(page);
    const faces = page.locator('.faces .slide-switch');
    await expect(faces).toHaveCSS('--slide-index', '0');
    await page.getByRole('button', { name: 'Costas', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(faces).toHaveCSS('--slide-index', '1');
    await expect(page.getByRole('group', { name: 'Corpo, de costas' })).toBeVisible();
  });
});

for (const scheme of ['light', 'dark'] as const) {
  for (const size of SIZES) {
    test(`exercícios em ${size.width} px: folhas e filtros em uso (${scheme})`, async ({
      page,
      context,
    }) => {
      await page.setViewportSize(size);
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      await startTraining(context, page);
      await openTraining(page, '/treino/exercicios?muscle=biceps&equipment=barbell');
      await waitForCatalog(page);
      await expectSound(page);
      await page.getByRole('button', { name: /^Equipamento/ }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expectSound(page);

      await openTraining(page, '/treino/exercicios/novo');
      await expectSound(page);
      await page.getByRole('button', { name: /^Equipamento/ }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expectSound(page);

      await openMap(page, '?muscle=chest');
      await expectSound(page);
    });
  }
}

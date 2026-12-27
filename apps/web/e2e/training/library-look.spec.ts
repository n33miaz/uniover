import { Locator, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { chart, expectChartDrawn, openProgress, startProgress } from './progress-support';
import { openMap } from './body-map-kit';
import {
  chooseMuscle,
  openTraining,
  startTraining,
  waitForCatalog,
} from './support/training-pages';
import { SEED_EXERCISE_IDS, SEED_ROUTINE_IDS } from './support/training-seed';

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

/** O que se move agora: as animações com fim, sem o brilho da espera nem a cor da borda de um campo. */
const moving = (page: Page) =>
  page.evaluate(
    () =>
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().iterations !== Infinity &&
            !(animation instanceof CSSTransition && animation.transitionProperty.endsWith('color')),
        ).length,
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

    // Arrastar a pílula escolhe o lado em que ela é solta.
    const box = await boxOf(track);
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width * 0.8, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.2, y, { steps: 4 });
    await page.mouse.up();
    await expect(kind.getByRole('radio', { name: 'Carga e reps' })).toBeChecked();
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

  test('o mouse solto fora da pílula não a arrasta ao voltar, e o próximo clique vale', async ({
    page,
    context,
  }) => {
    await startTraining(context, page);
    await openMap(page);
    const faces = page.locator('.faces .slide-switch');
    const box = await boxOf(faces);
    await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(0, 0);
    await page.mouse.up();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height / 2);
    await expect(faces).not.toHaveClass(/dragging/);
    await page.getByRole('button', { name: 'Costas', exact: true }).click();
    await expect(page.getByRole('group', { name: 'Corpo, de costas' })).toBeVisible();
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

test.describe('rotinas', () => {
  const editor = async (page: Page) => {
    await openTraining(page, `/treino/rotinas/${SEED_ROUTINE_IDS.a}`);
    await expect(page.locator('.item')).toHaveCount(3);
  };
  const names = (page: Page) => page.locator('.item .name');

  test('a próxima rotina é o cartão de Hoje: resumo numa linha e a ação principal com 60 px', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await startTraining(context, page);
    await openTraining(page, '/treino/rotinas');
    const card = page.locator('.next-card');
    await expect(card).toBeVisible();
    expect((await boxOf(card.locator('.meta'))).height).toBeLessThan(24);
    expect((await boxOf(card.getByRole('button', { name: 'Iniciar Treino' }))).height).toBe(60);
    await expect(page.locator('.primary:visible')).toHaveCount(1);
  });

  test('séries, repetições e descanso são a pílula do treino ao vivo, e o número também se digita', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 360, height: 640 });
    await startTraining(context, page);
    await editor(page);
    await page.locator('.item .summary').first().click();
    const pills = page.locator('.panel app-live-stepper');
    await expect(pills).toHaveCount(4);
    for (const button of await pills.getByRole('button').all()) {
      const box = await boxOf(button);
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(60);
    }
    const meta = page.locator('.item .meta').first();
    await page.getByRole('button', { name: 'Aumentar descanso' }).click();
    await expect(meta).toHaveText('4 séries · 6–10 reps · 135 s');
    const sets = page.getByRole('group', { name: 'Séries' }).getByRole('textbox');
    await sets.fill('6');
    await expect(meta).toHaveText('6 séries · 6–10 reps · 135 s');
    // Fora do limite vale o limite; vazio volta ao que valia.
    await sets.fill('99');
    await sets.blur();
    await expect(sets).toHaveValue('20');
    await sets.fill('');
    await sets.blur();
    await expect(sets).toHaveValue('20');
  });

  test('a ordem muda pela alça à direita e, no exercício aberto, por Subir e Descer', async ({
    page,
    context,
  }) => {
    await startTraining(context, page);
    await editor(page);
    const item = page.locator('.item').first();
    const [row, grip] = [await boxOf(item), await boxOf(item.locator('.grip'))];
    expect(grip.width).toBeGreaterThanOrEqual(44);
    expect(row.x + row.width - (grip.x + grip.width)).toBeLessThanOrEqual(8);
    await expect(page.getByRole('button', { name: /^(Subir|Descer) / })).toHaveCount(0);

    await item.locator('.summary').click();
    const down = page.getByRole('button', { name: 'Descer Supino reto com barra' });
    await down.focus();
    await page.keyboard.press('Enter');
    await expect(names(page).nth(1)).toHaveText('Supino reto com barra');
    // A linha andou aberta e o foco foi com ela.
    await expect(down).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(names(page).nth(2)).toHaveText('Supino reto com barra');
    await expect(page.getByRole('button', { name: 'Subir Supino reto com barra' })).toBeFocused();
  });

  test('salvar é a única ação principal, no pé da tela, e a pergunta de saída toma o lugar dela', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await startTraining(context, page);
    await editor(page);
    const primary = page.locator('.primary:visible');
    await expect(primary).toHaveText(['Salvar Rotina']);
    const save = await boxOf(primary);
    expect(664 - (save.y + save.height)).toBeLessThanOrEqual(16);
    await page.getByLabel('Nome da rotina').fill('Treino A · Peito');
    await page.getByRole('button', { name: 'Cancelar' }).click();
    await expect(primary).toHaveText(['Continuar Editando']);
    expect(await moving(page)).toBe(0);
    expect((await boxOf(primary)).y).toBe(save.y);
  });

  for (const scheme of ['light', 'dark'] as const) {
    for (const size of SIZES) {
      test(`lista e editor em ${size.width} px (${scheme})`, async ({ page, context }) => {
        await page.setViewportSize(size);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await startTraining(context, page);
        await openTraining(page, '/treino/rotinas');
        await expect(page.locator('.next-card')).toBeVisible();
        await expectSound(page);
        await editor(page);
        await page.locator('.item .summary').nth(1).click();
        await expectSound(page);
        await page.getByRole('button', { name: 'Remover da rotina' }).click();
        await expectSound(page);
        await page.getByRole('button', { name: 'Descer Supino inclinado com halteres' }).click();
        await page.getByRole('button', { name: 'Cancelar' }).click();
        await expectSound(page);
      });
    }
  }
});

test.describe('progresso', () => {
  test.use({ timezoneId: 'America/Sao_Paulo', locale: 'pt-BR' });

  const exercise = (page: Page) => page.getByRole('button', { name: /^Exercício do gráfico: / });

  test('a resposta vem primeiro: o valor e quanto mudou, o gráfico e o período na primeira tela', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await startProgress(context, page);
    await openProgress(page);
    await expectChartDrawn(page);
    const tabs = await boxOf(page.getByRole('navigation', { name: 'Abas do módulo' }));
    let above = 0;
    for (const part of [
      exercise(page),
      page.locator('.headline'),
      chart(page),
      page.getByRole('group', { name: 'Período do gráfico' }),
    ]) {
      const box = await boxOf(part);
      expect(box.y).toBeGreaterThanOrEqual(above);
      above = box.y + box.height;
    }
    expect(above).toBeLessThanOrEqual(tabs.y);
    await expect(page.locator('.headline')).toContainText('54 kg');
    await expect(page.locator('.headline')).toContainText('+10,7 kg desde 02/09');
  });

  test('o seletor que passa atrás da barra de abas não aparece por cima dela', async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 390, height: 664 });
    await startProgress(context, page);
    await openProgress(page);
    await expectChartDrawn(page);
    const tabs = page.getByRole('navigation', { name: 'Abas do módulo' });
    const metric = page.getByRole('group', { name: 'Métrica do gráfico' });
    // O seletor fica com o meio na altura do meio da barra.
    const [bar, seg] = [await boxOf(tabs), await boxOf(metric)];
    await page.evaluate(
      (by) => window.scrollBy(0, by),
      seg.y + seg.height / 2 - (bar.y + bar.height / 2),
    );
    await settle(page);
    const over = await tabs.evaluate((node) => {
      const { left, top, width, height } = node.getBoundingClientRect();
      return Array.from({ length: 40 }, (_, n) =>
        document.elementFromPoint(left + ((n + 0.5) * width) / 40, top + height / 2),
      ).filter((hit) => !node.contains(hit)).length;
    });
    expect(over).toBe(0);
  });

  test('o exercício é uma linha que abre a folha, com o de agora marcado', async ({
    page,
    context,
  }) => {
    await startProgress(context, page);
    await openProgress(page);
    await exercise(page).click();
    const sheet = page.getByRole('dialog', { name: 'Outro Exercício' });
    await expect(sheet.getByRole('button', { pressed: true })).toContainText(
      'Supino reto com barra',
    );
    await sheet.getByRole('button', { name: /^Remada sentada na polia/ }).click();
    await expect(sheet).toHaveCount(0);
    await expect(exercise(page)).toHaveText('Remada sentada na polia');
    await expect(exercise(page)).toBeFocused();
  });

  test('a métrica e o período são a pílula que desliza, também pelo teclado', async ({
    page,
    context,
  }) => {
    await startProgress(context, page);
    await openProgress(page);
    const period = page.getByRole('group', { name: 'Período do gráfico' });
    await expect(period).toHaveClass(/slide-switch/);
    await expect(period).toHaveCSS('--slide-index', '0');
    await period.getByRole('button', { name: 'Tudo' }).focus();
    await page.keyboard.press('Enter');
    await expect(period).toHaveCSS('--slide-index', '2');
    await expect(page.getByRole('group', { name: 'Métrica do gráfico' })).toHaveClass(
      /slide-switch/,
    );
  });

  test('exportar fica nos três pontos, a um toque da folha', async ({ page, context }) => {
    await startProgress(context, page);
    await openProgress(page);
    const more = page.getByRole('button', { name: 'Mais opções' });
    await more.click();
    const sheet = page.getByRole('dialog', { name: 'Exportar e Compartilhar' });
    await expect(sheet.locator('.ui-row')).toHaveCount(3);
    await sheet.getByRole('button', { name: 'Fechar' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(more).toBeFocused();
    // Sair da aba leva a opção junto.
    await page.getByRole('link', { name: 'Corpo' }).click();
    await expect(page).toHaveURL(/\/treino\/corpo$/);
    await expect(more).toHaveCount(0);
  });

  test('trocar o período não empurra o que vem abaixo', async ({ page, context }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await startProgress(context, page);
    await openProgress(page);
    await expectChartDrawn(page);
    const period = page.getByRole('group', { name: 'Período do gráfico' });
    await period.evaluate((node) => {
      const seen = new Set<number>();
      (window as unknown as { __tops: Set<number> }).__tops = seen;
      const read = () => {
        seen.add(Math.round(node.getBoundingClientRect().top));
        requestAnimationFrame(read);
      };
      read();
    });
    await period.getByRole('button', { name: '6 meses' }).click();
    await expect(page.locator('.delta')).toHaveText('+14 kg desde 10/06');
    await settle(page);
    expect(
      await page.evaluate(() => (window as unknown as { __tops: Set<number> }).__tops.size),
    ).toBe(1);
  });

  for (const scheme of ['light', 'dark'] as const) {
    for (const size of SIZES) {
      test(`progresso em ${size.width} px (${scheme})`, async ({ page, context }) => {
        await page.setViewportSize(size);
        await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
        await startProgress(context, page);
        await openProgress(page);
        await expectChartDrawn(page);
        await expectSound(page);
        await exercise(page).click();
        await expectSound(page);
        await page.getByRole('button', { name: 'Cancelar' }).click();
        await page.getByRole('button', { name: 'Mais opções' }).click();
        await expect(page.getByRole('dialog', { name: 'Exportar e Compartilhar' })).toBeVisible();
        await expectSound(page);
      });
    }
  }
});

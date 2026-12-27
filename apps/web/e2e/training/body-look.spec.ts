import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { openTraining, startTraining } from './support/training-pages';
import type { TrainingServer } from './support/training-server';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block', timezoneId: 'America/Sao_Paulo', locale: 'pt-BR' });

/** O Corpo, as avaliações e o diário com as peças do resto do app: seletor que desliza, folhas, linhas e uma ação sob o polegar. */

const today = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(Date.now());

function seedDay(server: TrainingServer): void {
  server.seed('body-entries', [
    { id: '41000000-0000-4000-8000-000000000001', measuredOn: '2026-09-01', weightKg: 83.2 },
    { id: '41000000-0000-4000-8000-000000000002', measuredOn: today(), weightKg: 82.4 },
  ]);
  server.seed('meals', [
    {
      id: '43000000-0000-4000-8000-000000000001',
      eatenOn: today(),
      eatenAt: null,
      mealType: 'breakfast',
      foodId: null,
      name: 'Café com leite',
      quantityG: 200,
      kcal: 95,
      proteinG: 5,
      carbG: 11,
      fatG: 2,
      note: null,
    },
  ]);
}

async function openBody(page: Page): Promise<void> {
  await openTraining(page, '/treino/corpo');
  await page.getByRole('button', { name: 'Entendi' }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function openDiary(page: Page): Promise<void> {
  await openTraining(page, '/treino/alimentacao');
  await expect(page.locator('app-loading-frame')).toHaveCount(0);
}

const tabs = (page: Page) => page.getByRole('group', { name: 'Seções do corpo' });
const pill = (track: Locator) =>
  track.evaluate((node) => {
    const style = getComputedStyle(node, '::before');
    return {
      side: Math.round(new DOMMatrix(style.transform).e / parseFloat(style.width)),
      transition: style.transitionDuration,
    };
  });

for (const [width, height] of [
  [360, 640],
  [390, 664],
] as const) {
  test(`em ${width} x ${height} a ação de cada tela cabe inteira na primeira vista, e só há uma`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const server = await startTraining(context, page);
    seedDay(server);
    for (const [open, name] of [
      [openBody, 'Registrar Peso'],
      [openDiary, 'Adicionar Refeição'],
      [(target: Page) => openTraining(target, '/treino/corpo/avaliacoes'), 'Nova Avaliação'],
    ] as const) {
      await open(page);
      await settle(page);
      const main = page.locator('app-training-page .ui-btn.primary:visible');
      await expect(main).toHaveCount(1);
      await expect(main).toHaveText(new RegExp(name));
      const box = (await main.boundingBox())!;
      expect(box.height, name).toBeGreaterThanOrEqual(60);
      expect(box.y + box.height, name).toBeLessThanOrEqual(
        (await page.locator('app-tab-bar').boundingBox())!.y,
      );
      await expectNoHorizontalScroll(page);
    }
  });
}

test('as abas, o período e a face são a pílula que desliza, pelo toque e pelo teclado', async ({
  page,
  context,
}) => {
  const server = await startTraining(context, page);
  seedDay(server);
  await openBody(page);
  for (const name of ['Seções do corpo', 'Período do gráfico', 'Face da silhueta'])
    await expect(page.getByRole('group', { name })).toHaveClass(/slide-switch/);

  expect((await pill(tabs(page))).side).toBe(0);
  await tabs(page).getByRole('button', { name: 'Fotos' }).focus();
  await page.keyboard.press('Enter');
  await expect(tabs(page).getByRole('button', { name: 'Fotos' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect.poll(async () => (await pill(tabs(page))).side).toBe(2);

  // Arrastar a pílula escolhe o lado em que ela é solta.
  const box = (await tabs(page).boundingBox())!;
  await page.mouse.move(box.x + box.width * 0.85, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * 0.5, box.y + box.height / 2, { steps: 4 });
  await page.mouse.up();
  await expect(tabs(page).getByRole('button', { name: 'Registros' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('o mouse que sai apertado da trilha num salto não engole o próximo clique', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openBody(page);
  await tabs(page).getByRole('button', { name: 'Registros' }).click();
  await page.getByRole('button', { name: 'Preencher Perfil' }).click();
  const sheet = page.getByRole('dialog', { name: 'Seu Perfil' });
  await settle(page);
  const box = (await sheet.getByRole('radiogroup').boundingBox())!;
  await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(0, 0);
  await page.mouse.up();
  const female = sheet.getByRole('radio', { name: 'Feminino' });
  await female.click();
  await expect(female).toBeChecked();
});

test('com menos movimento as abas trocam sem deslizar e o estado continua claro', async ({
  page,
  context,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await startTraining(context, page);
  await openBody(page);
  await tabs(page).getByRole('button', { name: 'Registros' }).click();
  expect(await pill(tabs(page))).toEqual({ side: 1, transition: '0s' });
  await expect(page.locator('.section-content')).not.toHaveClass(/forward/);
});

test('o peso de hoje se registra com um dedo: parte do último, soma 0,1 e segurar repete', async ({
  page,
  context,
}) => {
  const server = await startTraining(context, page);
  seedDay(server);
  await openBody(page);
  await expect(page.locator('.weight-value')).toHaveText(/82,4/);
  await page.getByRole('button', { name: 'Registrar Peso' }).click();
  const sheet = page.getByRole('dialog', { name: 'Registrar Peso' });
  const field = sheet.getByLabel('Peso (kg)');
  await expect(field).toHaveValue('82,4');
  await settle(page);
  await sheet.getByRole('button', { name: 'Diminuir 0,1 kg' }).click();
  await expect(field).toHaveValue('82,3');

  const more = (await sheet.getByRole('button', { name: 'Somar 0,1 kg' }).boundingBox())!;
  expect(Math.min(more.width, more.height)).toBeGreaterThanOrEqual(60);
  await page.mouse.move(more.x + more.width / 2, more.y + more.height / 2);
  await page.mouse.down();
  await expect(field).toHaveValue('82,5');
  await page.mouse.up();
  await sheet.getByRole('button', { name: 'Diminuir 0,1 kg' }).focus();
  const held = await field.inputValue();
  await page.keyboard.press('Enter');
  await expect(field).not.toHaveValue(held);

  await field.fill('81,9');
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(page.locator('.weight-value')).toHaveText(/81,9/);
});

test('a forma de espera do Corpo tem a ordem e as alturas da tela', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await startTraining(context, page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/api/v1/training/**', async (route) => {
    await gate;
    await route.fallback();
  });
  const tops = (selectors: readonly string[]) =>
    Promise.all(
      selectors.map(async (selector) => {
        const box = (await page.locator(selector).first().boundingBox())!;
        return [Math.round(box.y), Math.round(box.height)];
      }),
    );
  await openTraining(page, '/treino/corpo');
  await expect(page.locator('app-body-skeleton')).toBeVisible();
  const waiting = await tops(['.sk-weight', 'app-body-skeleton .ui-group']);
  release();
  await expect(page.locator('app-body-skeleton')).toHaveCount(0);
  const ready = await tops(['.weight-card', '.signals']);
  for (const [index, [y, height]] of ready.entries()) {
    expect(Math.abs(y - waiting[index][0])).toBeLessThanOrEqual(2);
    expect(Math.abs(height - waiting[index][1])).toBeLessThanOrEqual(2);
  }
});

for (const [path, variant, pairs] of [
  [
    '/treino/corpo',
    'training-body',
    [
      ['.bs-body-tabs', '.tabs'],
      ['.bs-weight-card', '.weight-card'],
      ['.bs-weight-card .bs-cta', '.weight-card .go'],
      ['.bs-body-signals', '.signals'],
      ['.bs-map-panel', '.map'],
    ],
  ],
  [
    '/treino/alimentacao',
    'training-food',
    [
      ['.bs-route-head', '.day-card'],
      ['.bs-route-hero', '.total'],
      ['.bs-route-art', '.total .go'],
    ],
  ],
] as const) {
  test(`o desenho de abertura de ${path} tem a ordem e as alturas da tela`, async ({
    page,
    context,
  }) => {
    const size = { width: 390, height: 664 };
    await page.setViewportSize(size);
    await startTraining(context, page);
    await openTraining(page, path);
    await expect(page.locator(pairs[0][1]).first()).toBeVisible();
    await expect(page.locator('app-loading-frame')).toHaveCount(0);
    await settle(page);

    // Em outra aba: no WebKit, o about:blank desta herda a CSP do site, que recusa as folhas em linha do teste.
    const drawing = await context.newPage();
    const source = (file: string) => readFileSync(resolve(process.cwd(), 'src', file), 'utf8');
    await drawing.setViewportSize(size);
    await drawing.setContent(
      source('index.html').replace('<script src="boot-skeleton.js" defer></script>', ''),
    );
    await drawing.addStyleTag({ content: source('styles.css') });
    await drawing.addStyleTag({ content: source('boot-skeleton.css') });
    await drawing.evaluate((name) => {
      document.documentElement.setAttribute('data-boot', name);
    }, variant);
    for (const [bone, block] of pairs) {
      const drawn = (await drawing.locator(`.bs-training ${bone}`).first().boundingBox())!;
      const real = (await page.locator(block).first().boundingBox())!;
      for (const side of ['x', 'y', 'width', 'height'] as const)
        expect(Math.abs(drawn[side] - real[side]), `${block}: ${side}`).toBeLessThanOrEqual(4);
    }
  });
}

test('o que não cabe numa linha é uma linha que abre a folha, e o foco volta a ela', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openDiary(page);
  await page.getByRole('button', { name: 'Adicionar Refeição' }).click();
  const form = page.getByRole('dialog', { name: 'Adicionar Refeição' });
  const row = form.getByRole('button', { name: /^Refeição/ });
  await row.click();
  const choices = page.getByRole('dialog', { name: 'Refeição', exact: true });
  await expect(choices.getByRole('listitem')).toHaveCount(5);
  await choices.getByRole('button', { name: 'Jantar' }).click();
  await expect(choices).toHaveCount(0);
  await expect(row).toContainText('Jantar');
  await expect(row).toBeFocused();
});

test('no diário o que se comeu vem primeiro, e corrigir e apagar moram na folha da refeição', async ({
  page,
  context,
}) => {
  const server = await startTraining(context, page);
  seedDay(server);
  await openDiary(page);
  await expect(page.locator('.total h3')).toHaveText(/95\s*kcal/);
  await expect(page.locator('.meal-group')).toHaveCount(1);
  await expect(page.locator('#food-search')).toHaveCount(0);

  await page.getByRole('button', { name: /^Editar Café com leite/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Editar Refeição' });
  await sheet.getByRole('button', { name: 'Apagar Refeição' }).click();
  await sheet.getByRole('button', { name: 'Confirmar' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Refeição apagada.' })).toBeVisible();
  await expect(page.locator('.meal-group')).toHaveCount(0);
});

test('exportar e excluir a avaliação ficam nos três pontos do cabeçalho', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openTraining(page, '/treino/corpo/avaliacoes/nova');
  await page.getByLabel('Origem / clínica / sistema').fill('Clínica de teste');
  await page.getByRole('button', { name: 'Salvar Avaliação' }).click();
  await expect(page.getByRole('link', { name: 'Editar Avaliação' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Excluir Avaliação' })).toHaveCount(0);

  const menu = page.getByRole('dialog', { name: 'Opções' });
  const more = page.locator('app-page-top-bar').getByRole('button', { name: 'Mais opções' });
  await more.click();
  const download = page.waitForEvent('download');
  await menu.getByRole('button', { name: 'Exportar Avaliação' }).click();
  expect((await download).suggestedFilename()).toMatch(/^avaliacao-fisica-.*\.json$/);

  await more.click();
  page.once('dialog', (dialog) => void dialog.accept());
  await menu.getByRole('button', { name: 'Excluir Avaliação' }).click();
  await expect(page).toHaveURL(/\/treino\/corpo\/avaliacoes$/);
  await expect(more).toHaveCount(0);
});

for (const scheme of ['light', 'dark'] as const) {
  for (const width of [360, 390]) {
    test(`telas e folhas em ${width} px, tema ${scheme}: sem rolagem lateral, alvos de 44 px e sem violação`, async ({
      page,
      context,
    }) => {
      await page.setViewportSize({ width, height: 664 });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
      const server = await startTraining(context, page);
      seedDay(server);
      const check = async () => {
        await settle(page);
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
      };
      const sheet = page.getByRole('dialog');
      const leave = async () => {
        await sheet.getByRole('button', { name: 'Cancelar' }).click();
        await expect(sheet).toHaveCount(0);
      };
      await openBody(page);
      await check();
      await page.getByRole('button', { name: 'Registrar Peso' }).click();
      await check();
      await leave();
      await page.getByRole('button', { name: /^Medidas\b/ }).click();
      await check();
      await leave();
      await tabs(page).getByRole('button', { name: 'Registros' }).click();
      await page.getByRole('button', { name: 'Preencher Perfil' }).click();
      await check();
      await leave();
      await openDiary(page);
      await check();
      await page.getByRole('button', { name: /^Editar Café/ }).click();
      await check();
      // Os títulos cabem numa linha.
      const lines = await sheet
        .getByRole('heading')
        .first()
        .evaluate((node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getClientRects().length;
        });
      expect(lines).toBe(1);
    });
  }
}

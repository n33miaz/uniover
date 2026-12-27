import { Locator, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { openTraining, startTraining } from './support/training-pages';

/**
 * O padrão das telas de corpo, avaliações e alimentação: a mesma margem das outras abas, alvos de 44 px, um controle só
 * para cada coisa e o axe sem violação em cada estado. O movimento fica reduzido: as medidas veem a tela parada.
 */

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block', timezoneId: 'America/Sao_Paulo', locale: 'pt-BR' });

const GUTTER = 16;

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
});

async function expectStandard(page: Page): Promise<void> {
  await settle(page);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

async function openBody(page: Page): Promise<void> {
  await openTraining(page, '/treino/corpo');
  await page.getByRole('button', { name: 'Entendi' }).click();
}

/** Registra um peso num dia contado a partir de hoje. */
async function addWeight(page: Page, kg: string, daysAgo: number): Promise<void> {
  await page.getByRole('button', { name: 'Registrar Peso' }).click();
  const sheet = page.getByRole('dialog', { name: 'Registrar Peso' });
  const day = sheet.getByLabel('Dia');
  const date = new Date(`${await day.inputValue()}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - daysAgo);
  await sheet.getByLabel('Peso (kg)').fill(kg);
  await day.fill(date.toISOString().slice(0, 10));
  await sheet.getByRole('button', { name: 'Salvar' }).click();
  await expect(sheet).toHaveCount(0);
}

const width = async (locator: Locator) => (await locator.boundingBox())!.width;

for (const [path, content] of [
  ['/treino/corpo', '.weight-card'],
  ['/treino/alimentacao', '.day-card'],
  ['/treino/corpo/avaliacoes', '.privacy'],
  ['/treino/corpo/avaliacoes/nova', 'fieldset'],
] as const) {
  test(`${path}: uma margem lateral só, a das outras telas`, async ({ page, context }) => {
    await startTraining(context, page);
    await openTraining(page, path);
    const card = page.locator(content).first();
    await expect(card).toBeVisible();
    await settle(page);
    const box = (await card.boundingBox())!;
    expect(box.x).toBeCloseTo(GUTTER, 0);
    expect(box.width).toBeCloseTo(page.viewportSize()!.width - 2 * GUTTER, 0);
  });
}

test('as três abas do Corpo cumprem os alvos de toque e a acessibilidade, vazias e com dados', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openBody(page);
  const tabs = ['Registros', 'Fotos', 'Resumo'];
  for (const name of tabs) {
    await page.getByRole('button', { name, exact: true }).click();
    await expectStandard(page);
  }
  await addWeight(page, '83,2', 40);
  await addWeight(page, '82,4', 0);
  for (const name of tabs) {
    await page.getByRole('button', { name, exact: true }).click();
    await expectStandard(page);
  }
});

test('registrar o peso cabe na primeira tela, sem registros e com o gráfico', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openBody(page);
  const weigh = page.getByRole('button', { name: 'Registrar Peso' });
  const bar = page.locator('app-tab-bar');
  const above = async (locator: Locator) => {
    const box = (await locator.boundingBox())!;
    return box.y + box.height <= (await bar.boundingBox())!.y;
  };
  expect(await above(weigh)).toBe(true);
  await addWeight(page, '83,2', 40);
  await addWeight(page, '82,4', 0);
  await page.evaluate(() => window.scrollTo(0, 0));
  expect(await above(weigh)).toBe(true);
});

test('o período fica junto do gráfico e muda os dados dele; em Registros não há período', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openBody(page);
  await addWeight(page, '83,2', 40);
  await addWeight(page, '82,4', 0);

  const card = page.locator('.chart-card');
  await card.getByText('Ver Dados do Período').click();
  await expect(card.locator('.entry')).toHaveCount(2);
  await card.getByRole('button', { name: '30 dias' }).click();
  await expect(card.locator('.entry')).toHaveCount(1);

  await page.getByRole('button', { name: 'Registros', exact: true }).click();
  await expect(page.locator('.entries .entry')).toHaveCount(2);
  await expect(page.getByRole('group', { name: 'Período do gráfico' })).toHaveCount(0);
});

test('Corpo: cada tela tem um caminho só para as fotos e para o perfil, e uma ação principal', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openBody(page);
  await expect(page.getByRole('button', { name: /Fotos/ })).toHaveCount(1);
  await expect(page.locator('.ui-btn.primary')).toHaveText(['Registrar Peso']);

  await page.getByRole('button', { name: 'Registros', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Preencher Perfil' })).toHaveCount(1);
  await expect(page.locator('.ui-btn.primary')).toHaveText(['Registrar Peso']);
});

test('nas folhas do Corpo o botão principal é o maior', async ({ page, context }) => {
  await startTraining(context, page);
  await openBody(page);
  await page.getByRole('button', { name: 'Registrar Peso' }).click();
  const sheet = page.getByRole('dialog', { name: 'Registrar Peso' });
  await settle(page);
  expect(await width(sheet.getByRole('button', { name: 'Salvar' }))).toBeGreaterThan(
    await width(sheet.getByRole('button', { name: 'Cancelar' })),
  );
});

test('o dia vazio mostra só o recado e o botão, e a refeição salva aparece com a confirmação', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openTraining(page, '/treino/alimentacao');
  await expect(page.getByText('Nada Registrado Neste Dia')).toBeVisible();
  await expect(page.locator('.meal-group')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Adicionar Refeição' })).toBeInViewport();
  await expectStandard(page);

  await page.getByRole('button', { name: 'Adicionar Refeição' }).click();
  const sheet = page.getByRole('dialog', { name: 'Adicionar Refeição' });
  await sheet.getByRole('button', { name: /^Refeição/ }).click();
  await page.getByRole('button', { name: 'Almoço', exact: true }).click();

  await page.getByRole('button', { name: 'Lançamento Livre' }).click();
  await page.getByLabel('Descrição do lançamento').fill('Registro de demonstração');
  for (const id of ['kcal', 'protein', 'carbs', 'fat']) await page.locator(`#free-${id}`).fill('1');
  await expectStandard(page);
  await page.getByRole('button', { name: 'Registrar Refeição' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator('.meal-group')).toHaveCount(1);
  await expect(page.locator('.meal-group h3')).toHaveText('Almoço');
  // O recado de que salvou aparece na primeira tela, logo abaixo do total do dia.
  await expect(page.getByText('Refeição registrada neste aparelho.')).toBeInViewport();
  await expectStandard(page);
});

test('avaliação: alvos de 44 px do formulário à foto, que abre numa folha', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openTraining(page, '/treino/corpo/avaliacoes/nova');
  await page.getByRole('button', { name: 'Adicionar Medida' }).click();
  await page.getByRole('combobox', { name: 'Medida' }).fill('weight');
  await page.getByLabel('Valor').fill('82.4');
  await page.getByLabel('Unidade').fill('kg');
  const image = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 2;
    return canvas.toDataURL('image/png').split(',')[1];
  });
  await page.locator('#documents').setInputFiles({
    name: 'relatorio.png',
    mimeType: 'image/png',
    buffer: Buffer.from(image, 'base64'),
  });
  await expectStandard(page);
  await page.getByRole('button', { name: 'Salvar Avaliação' }).click();
  await expect(page.locator('.measure')).toHaveCount(1);
  await expectStandard(page);

  await page.getByRole('button', { name: 'relatorio.png', exact: true }).click();
  const sheet = page.getByRole('dialog', { name: 'relatorio.png' });
  await expect(sheet.getByRole('img')).toBeVisible();
  expect(await sheet.evaluate((dialog) => dialog.matches(':modal'))).toBe(true);
  await sheet.getByRole('button', { name: 'Fechar' }).click();
  await expect(sheet).toHaveCount(0);
});

test('importar: a prévia tem os campos no tamanho de toque', async ({ page, context }) => {
  await startTraining(context, page);
  await openTraining(page, '/treino/corpo/avaliacoes/importar');
  await expectStandard(page);
  const assessment = {
    assessedOn: '2026-04-05',
    origin: 'Clínica sintética',
    measurements: [{ type: 'chest', reportedValue: 98, unit: 'cm', kind: 'measured' }],
  };
  await page.locator('#assessment-file').setInputFiles({
    name: 'avaliacao.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ exportType: 'physical-assessment', assessment })),
  });
  await expect(page.locator('.candidate')).toHaveCount(3);
  await expectStandard(page);
});

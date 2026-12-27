import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Page } from '@playwright/test';
import sharp from 'sharp';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, smallTargets } from '../screens/screen-helpers';
import { beginWorkout, concludeSet, installClock, openToday } from './support/today-pages';
import { seedBenchHistory } from './support/today-seed';
import { SEED_EXERCISE_IDS, SEED_ROUTINE_IDS } from './support/training-seed';
import { openTraining, startTraining, waitForCatalog } from './support/training-pages';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** As telas de Exercícios, Rotinas e Treino contra o `DESIGN.md`: movimento, textos que cabem, alvos e uma ação por tela. */

const MODULE = 'src/app/modules/training';
/** Outras áreas do módulo, com as suas próprias telas. */
const OTHER_AREAS = new Set(['foods', 'body', 'data', 'progress']);

function styleSources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return OTHER_AREAS.has(entry.name) ? [] : styleSources(path);
    return /\.css$|(?<!\.spec)\.ts$/.test(entry.name) ? [path] : [];
  });
}

/** Os textos dos botões e links que passam da borda do próprio controle. */
function spilledLabels(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('app-training-page .ui-btn'))
      .filter((node) => node.offsetParent !== null)
      .filter((node) => {
        const box = node.getBoundingClientRect();
        return Array.from(node.children).some((child) => {
          const inner = child.getBoundingClientRect();
          return inner.left < box.left || inner.right > box.right;
        });
      })
      .map((node) => node.textContent!.trim()),
  );
}

test('os tempos de movimento vêm dos tokens (só o anel que gira tem o seu)', () => {
  const loose = styleSources(MODULE).flatMap((path) =>
    readFileSync(path, 'utf8')
      .split('\n')
      .filter((line) =>
        /^\s*(transition|animation)?[^/*]*\b\d*\.?\d+m?s\b.*\b(ease|linear|var\(--ease)/.test(line),
      )
      .filter((line) => !/ring-spin/.test(line))
      .map((line) => `${path}: ${line.trim()}`),
  );
  expect(loose).toEqual([]);
});

for (const width of [360, 390]) {
  test(`em ${width} px nenhum botão das rotinas e do catálogo deixa o texto sair`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 740 });
    await startTraining(context, page);
    await openTraining(page, '/treino/rotinas');
    await expect(page.locator('.next-card')).toBeVisible();
    expect(await spilledLabels(page)).toEqual([]);
    await expectNoHorizontalScroll(page);

    await openTraining(page, '/treino/exercicios');
    await waitForCatalog(page);
    expect(await spilledLabels(page)).toEqual([]);
    // A contagem fica numa linha só ao lado das duas entradas.
    const lines = await page.locator('.number').evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return new Set(Array.from(range.getClientRects(), (rect) => Math.round(rect.top))).size;
    });
    expect(lines).toBe(1);

    await openTraining(page, '/treino/exercicios/mapa');
    const title = (await page.getByRole('heading', { name: 'Mapa do Treino' }).boundingBox())!;
    const faces = (await page.locator('.faces').boundingBox())!;
    expect(title.y + title.height, 'o seletor na linha do título').toBeGreaterThan(faces.y);
  });
}

test('a ficha abre na mesma altura das outras telas, com o nome comprido por inteiro', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openTraining(page, '/treino/exercicios/novo');
  await page.getByLabel('Nome').fill('Desenvolvimento militar sentado na máquina articulada');
  await page.getByRole('button', { name: /Músculo principal/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Ombros' }).click();
  await page.getByRole('button', { name: 'Salvar Exercício' }).click();
  const name = page.locator('.detail .name');
  await expect(name).toBeVisible();
  expect(await name.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);

  const header = (await page.locator('app-page-top-bar').boundingBox())!;
  const first = (await page.locator('.visuals').boundingBox())!;
  expect(first.y - (header.y + header.height)).toBeLessThanOrEqual(14);
});

test('o "x" de limpar a busca não é o azul do navegador', async ({
  page,
  context,
  browserName,
}) => {
  test.skip(browserName !== 'chromium', 'só o Chromium desenha o "x" azul');
  await startTraining(context, page);
  await openTraining(page, '/treino/exercicios');
  await waitForCatalog(page);
  const search = page.getByRole('searchbox', { name: 'Buscar exercício' });
  await search.fill('supino');
  // O navegador não informa o estilo dessa peça: procura pixels azuis no fim do campo, onde ele desenha o "x". O texto
  // digitado fica fora do recorte: a suavização das letras também pinta bordas azuis em algumas máquinas.
  const clip = await search.evaluate((field) => {
    const box = field.getBoundingClientRect();
    const style = getComputedStyle(field);
    const side = 1.5 * parseFloat(style.fontSize);
    const end = box.right - parseFloat(style.borderRightWidth) - parseFloat(style.paddingRight);
    return { x: end - side, y: box.y + (box.height - side) / 2, width: side, height: side };
  });
  const { data, info } = await sharp(await page.screenshot({ clip }))
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let blue = 0;
  let drawn = 0;
  for (let at = 0; at < data.length; at += info.channels) {
    if (data[at + 2] > data[at] + 40 && data[at + 2] > data[at + 1] + 40) blue += 1;
    // O canto do recorte é o fundo do campo: o que difere dele é o "x".
    if ([0, 1, 2].some((channel) => Math.abs(data[at + channel] - data[channel]) > 40)) drawn += 1;
  }
  expect(drawn, 'o "x" está dentro do recorte').toBeGreaterThan(0);
  expect(blue).toBe(0);
});

test('a data do último treino cabe na linha de Hoje', async ({ page, context }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  await installClock(page);
  const server = await startTraining(context, page);
  seedBenchHistory(server);
  await openToday(page);
  const date = page.locator('.links .ui-row-sub').last();
  await expect(date).toBeVisible();
  expect(await date.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true);
});

test('as dobras do treino usam a seta do app, e com menos movimento abrem paradas', async ({
  page,
  context,
}) => {
  await installClock(page);
  const server = await startTraining(context, page);
  seedBenchHistory(server);
  await openToday(page);
  await beginWorkout(page);
  await concludeSet(page);
  const summary = page.locator('app-rest-more summary');
  await expect(summary).toHaveCSS('list-style-type', 'none');
  await expect(summary).toHaveCSS('min-height', '44px');
  await summary.click();
  const motion = () =>
    page.locator('app-rest-more .details').evaluate((node) => getComputedStyle(node).animationName);
  await expect.poll(motion).toBe('ui-rise');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(motion).toBe('none');
});

for (const scheme of ['light', 'dark'] as const) {
  test(`painéis abertos passam no acesso e nos alvos de 44 px (${scheme})`, async ({
    page,
    context,
  }) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await startTraining(context, page);
    const check = async () => {
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
    };
    await openTraining(page, '/treino/rotinas');
    await page.getByRole('button', { name: /^Ver Mais/ }).click();
    await expect(page.locator('.list .ui-row').first()).toBeVisible();
    await check();
    await openTraining(page, `/treino/rotinas/${SEED_ROUTINE_IDS.a}`);
    await page.locator('.item .summary').first().click();
    await check();
    await openTraining(page, `/treino/exercicios/${SEED_EXERCISE_IDS.bench}`);
    await page.getByRole('button', { name: 'Editar', exact: true }).click();
    await check();
  });
}

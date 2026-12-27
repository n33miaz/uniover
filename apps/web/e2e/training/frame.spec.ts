import { Locator, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { beginWorkout, installClock, openToday, stubDevice } from './support/today-pages';
import { seedBenchHistory } from './support/today-seed';
import { openTraining, startTraining, waitForCatalog } from './support/training-pages';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** O que o cabeçalho e os seletores do Treino têm em comum com o controle da TV, o do PC e os Ajustes. */

const look = (target: Locator) =>
  target.evaluate((node) => {
    const style = getComputedStyle(node);
    const { width, height } = node.getBoundingClientRect();
    return {
      width,
      height,
      corner: style.borderTopLeftRadius,
      border: `${style.borderTopWidth} ${style.borderTopColor}`,
      background: style.backgroundColor,
    };
  });

const goOffline = (page: Page) => page.evaluate(() => window.dispatchEvent(new Event('offline')));

test('voltar e mais opções são o mesmo círculo, com o ponto de sincronização ao lado e o título no meio da tela', async ({
  page,
  context,
}) => {
  await installClock(page);
  await stubDevice(page, {});
  const server = await startTraining(context, page);
  seedBenchHistory(server);
  await openToday(page);
  await beginWorkout(page);
  server.offline = true;
  await goOffline(page);

  const header = page.locator('app-page-top-bar');
  const back = header.locator('.back');
  const more = header.getByRole('button', { name: 'Mais opções' });
  const dot = header.locator('.ring');
  await expect(dot).toHaveAttribute('data-state', 'offline');
  for (const width of [360, 390]) {
    await page.setViewportSize({ width, height: 664 });
    await settle(page);
    const circle = await look(back);
    expect(circle).toMatchObject({ width: 44, height: 44, corner: '50%' });
    expect(await look(more)).toEqual(circle);

    const [title, side, state] = await Promise.all(
      [header.locator('h1'), more, dot].map(async (part) => (await part.boundingBox())!),
    );
    expect(Math.abs(title.x + title.width / 2 - width / 2)).toBeLessThan(1);
    expect(width - (side.x + side.width)).toBe(16);
    expect(state.x + state.width).toBeLessThanOrEqual(side.x);
    await expectNoHorizontalScroll(page);
  }
  // O desenho tem o tamanho do ponto de estado da TV e do PC, dentro do alvo de 44 px.
  await expect(dot.locator('svg')).toHaveCSS('width', '24px');
});

test('o cabeçalho segue no alto com a lista rolada', async ({ page, context }) => {
  await startTraining(context, page, { extra: 40 });
  await openTraining(page, '/treino/exercicios');
  await waitForCatalog(page);
  await page.evaluate(() => window.scrollTo(0, 900));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(300);
  expect((await page.locator('app-page-top-bar').boundingBox())!.y).toBe(0);
});

test('os seletores são a pílula que desliza do app, pelo toque e pelo teclado', async ({
  page,
  context,
}) => {
  await startTraining(context, page);
  await openTraining(page, '/treino/progresso');
  const sections = page.getByRole('navigation', { name: 'Seções de progresso' });
  await expect(sections).toHaveClass(/slide-switch/);

  await openTraining(page, '/treino/exercicios');
  await waitForCatalog(page);
  const choice = page.getByRole('navigation', { name: 'Catálogo ou rotinas' });
  await expect(choice).toHaveClass(/slide-switch/);
  const pill = () =>
    choice.evaluate((node) => {
      const style = getComputedStyle(node, '::before');
      return { x: new DOMMatrix(style.transform).e, width: parseFloat(style.width) };
    });
  expect((await pill()).x).toBe(0);

  await choice.getByRole('link', { name: 'Rotinas' }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/treino\/rotinas$/);
  await expect(choice.getByRole('link', { name: 'Rotinas' })).toBeFocused();
  await expect
    .poll(async () => {
      const { x, width } = await pill();
      return Math.round(x - width);
    })
    .toBe(0);
});

test('com menos movimento a pílula troca de lado sem deslizar', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await startTraining(context, page);
  await openTraining(page, '/treino/rotinas');
  const choice = page.getByRole('navigation', { name: 'Catálogo ou rotinas' });
  await expect(choice).toHaveCSS('--slide-index', '1');
  expect(
    await choice.evaluate((node) => getComputedStyle(node, '::before').transitionDuration),
  ).toBe('0s');
});

test('a folha segue o dedo pelo puxador: pouco volta ao lugar, bastante fecha e devolve o foco', async ({
  page,
  context,
}) => {
  await installClock(page);
  await stubDevice(page, {});
  await startTraining(context, page);
  await openToday(page, { history: false });
  const opener = page.getByRole('button', { name: 'Configurar Rotina' });
  await opener.click();
  const sheet = page.getByRole('dialog', { name: 'Configurar Rotina' });
  await settle(page);
  const top = async () => Math.round((await sheet.boundingBox())!.y);
  const rest = await top();
  const x = page.viewportSize()!.width / 2;

  await page.mouse.move(x, rest + 12);
  await page.mouse.down();
  await page.mouse.move(x, rest + 52);
  expect(await top()).toBe(rest + 40);
  await page.mouse.up();
  await expect.poll(top).toBe(rest);

  await page.mouse.move(x, rest + 12);
  await page.mouse.down();
  await page.mouse.move(x, rest + 132, { steps: 3 });
  await page.mouse.up();
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();
});

for (const scheme of ['light', 'dark'] as const) {
  test(`cabeçalho e seletores em 360 px: acesso e alvos de 44 px (${scheme})`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 360, height: 664 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    const server = await startTraining(context, page);
    for (const path of ['/treino/exercicios', '/treino/rotinas', '/treino/progresso']) {
      await openTraining(page, path);
      await expect(page.locator('app-section-switch')).toBeVisible();
      await expect(page.locator('app-loading-frame')).toHaveCount(0);
      server.offline = path === '/treino/progresso';
      if (server.offline) await goOffline(page);
      await settle(page);
      await expectNoHorizontalScroll(page);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
    }
  });
}

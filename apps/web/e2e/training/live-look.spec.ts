import { BrowserContext, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import {
  beginWorkout,
  concludeSet,
  fieldValue,
  installClock,
  openToday,
  stubDevice,
  tap,
} from './support/today-pages';
import { seedBenchHistory } from './support/today-seed';
import { pendingWrites, startTraining } from './support/training-pages';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** O treino ao vivo com uma mão: a ação principal sob o polegar, a série sempre à vista e o anel do descanso. */

async function launch(context: BrowserContext, page: Page) {
  await installClock(page);
  await stubDevice(page, { vibrate: true });
  const server = await startTraining(context, page);
  seedBenchHistory(server);
  await openToday(page);
  await beginWorkout(page);
  return server;
}

const boxOf = async (page: Page, name: string) =>
  (await page.getByRole('button', { name, exact: true }).boundingBox())!;

for (const width of [360, 390]) {
  test(`em ${width} px a ação principal fica no pé da tela, no mesmo lugar na série e no descanso`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height: 664 });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await launch(context, page);
    await settle(page);
    const complete = await boxOf(page, 'Concluir Série');
    expect(complete.height).toBeGreaterThanOrEqual(64);
    expect(complete.width).toBeGreaterThan(width - 40);
    expect(664 - (complete.y + complete.height)).toBeLessThanOrEqual(16);
    await expect(page.locator('app-live-session .primary:visible')).toHaveCount(1);
    await expectNoHorizontalScroll(page);

    await concludeSet(page);
    await expect(page.locator('.rest')).toBeVisible();
    await settle(page);
    const skip = await boxOf(page, 'Pular Descanso');
    expect(Math.abs(skip.y - complete.y)).toBeLessThanOrEqual(1);
    expect(skip.height).toBe(complete.height);
    await expect(page.locator('app-live-session .primary:visible')).toHaveCount(1);
    await expectNoHorizontalScroll(page);
  });
}

test('o exercício e a série seguem à vista com a tela rolada', async ({ page, context }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await launch(context, page);
  await page.getByRole('button', { name: /Esforço \(RPE\)/ }).click();
  await page.getByRole('button', { name: 'Última Vez e Sugestão' }).click();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(40);
  await settle(page);
  const header = (await page.locator('app-page-top-bar').boundingBox())!;
  for (const line of ['.top .name', '.set-title']) {
    const box = (await page.locator(line).boundingBox())!;
    expect(box.y, line).toBeGreaterThanOrEqual(header.y + header.height - 1);
    expect(box.y, line).toBeLessThan(160);
    // Nada passa por cima da linha.
    expect(
      await page.locator(line).evaluate((node) => {
        const { left, top, height } = node.getBoundingClientRect();
        return node.contains(document.elementFromPoint(left + 8, top + height / 2));
      }),
      line,
    ).toBe(true);
  }
});

test('ao concluir, a faixa da série se enche e o título passa à seguinte', async ({
  page,
  context,
}) => {
  await launch(context, page);
  const steps = page.locator('.steps .step');
  await expect(steps).toHaveCount(4);
  await expect(page.locator('.steps .step.done')).toHaveCount(0);
  await concludeSet(page);
  await expect(page.locator('.set-title')).toHaveText('Série 2 de 4');
  await expect(page.locator('.steps .step.done')).toHaveCount(1);
  const fill = (index: number) =>
    steps.nth(index).evaluate((node) => getComputedStyle(node, '::before').transform);
  await expect.poll(() => fill(0)).toBe('none');
  expect(await fill(1)).toBe('matrix(0, 0, 0, 1, 0, 0)');
});

test('o descanso é um anel com o tempo dentro, que se esvazia', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await launch(context, page);
  await concludeSet(page);
  const ring = page.locator('.rest .ring');
  await expect(ring).toBeVisible();
  const [outer, time] = [
    (await ring.boundingBox())!,
    (await page.locator('.rest .time').boundingBox())!,
  ];
  expect(outer.width).toBe(outer.height);
  expect(outer.width).toBeGreaterThanOrEqual(176);
  expect(time.x).toBeGreaterThan(outer.x);
  expect(time.x + time.width).toBeLessThan(outer.x + outer.width);
  const look = await ring.evaluate((node) => {
    const probe = node.appendChild(document.createElement('i'));
    probe.style.setProperty('background', 'var(--a-ring-rim)');
    const rim = getComputedStyle(probe).backgroundImage;
    probe.style.setProperty('background', 'var(--a-surface)');
    const surface = getComputedStyle(probe).backgroundColor;
    probe.remove();
    return {
      rim: getComputedStyle(node, '::before').backgroundImage === rim,
      disk: getComputedStyle(node.querySelector('.disk')!).backgroundColor === surface,
    };
  });
  expect(look).toEqual({ rim: true, disk: true });

  const left = () =>
    ring.evaluate((node) => Number(getComputedStyle(node).getPropertyValue('--left')));
  const before = await left();
  expect(before).toBeGreaterThan(0.9);
  await page.clock.fastForward(60_000);
  await expect.poll(left).toBeLessThan(0.55);
});

for (const [width, height, whole] of [
  [390, 664, ['Carga', 'Repetições']],
  [360, 640, ['Carga']],
] as const) {
  test(`em ${width} x ${height} o anel e os campos da próxima série ficam inteiros no descanso e no fim dele`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await launch(context, page);
    const field = (name: string) => page.getByRole('group', { name: new RegExp(`^${name}`) });
    // Mais carga que na última vez: a série bate o recorde e o descanso o mostra.
    await tap(page, 'Aumentar a carga');
    await concludeSet(page);
    // A linha "aguardando envio" sai quando a série chega ao servidor e sobe a tela: as medidas são todas de depois disso.
    await expect.poll(() => pendingWrites(page)).toBe(0);
    await expect(page.locator('.sending')).toHaveCount(0);
    const check = async () => {
      await settle(page);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      const bar = (await page.locator('.rest .ui-action-bar').boundingBox())!;
      const now = (await page.locator('.now').boundingBox())!;
      const ring = (await page.locator('.rest .ring').boundingBox())!;
      expect(ring.y).toBeGreaterThanOrEqual(now.y + now.height);
      expect(ring.width).toBeGreaterThanOrEqual(176);
      let above = ring.y + ring.height;
      for (const name of whole) {
        const box = (await field(name).boundingBox())!;
        expect(box.y, name).toBeGreaterThanOrEqual(above);
        above = box.y + box.height;
        expect(above, name).toBeLessThanOrEqual(bar.y);
      }
      // Encerrar e os detalhes vêm depois dos campos.
      const last = (await field('Repetições').boundingBox())!;
      for (const later of [
        page.getByRole('button', { name: 'Concluir Exercício' }),
        page.getByRole('button', { name: 'Concluir Treino' }),
        page.getByText('Ver recorde e detalhes'),
      ]) {
        expect((await later.boundingBox())!.y).toBeGreaterThanOrEqual(last.y + last.height);
      }
      // O tempo é o maior texto da tela.
      const sizes = await page.locator('app-training-page').evaluate((root) => {
        const size = (node: Element) => parseFloat(getComputedStyle(node).fontSize);
        const time = root.querySelector('.rest .time')!;
        return {
          time: size(time),
          others: Math.max(
            ...Array.from(root.querySelectorAll('*'))
              .filter((node) => !node.closest('.clock') && node.checkVisibility())
              .map(size),
          ),
        };
      });
      expect(sizes.time).toBeGreaterThan(sizes.others);
    };
    await check();
    await page.clock.fastForward(125_000);
    await expect(page.locator('.rest.over')).toBeVisible();
    await check();
  });
}

test('sem rede, o aviso de série aguardando envio não esconde os campos no descanso', async ({
  page,
  context,
}) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const server = await launch(context, page);
  server.offline = true;
  await concludeSet(page);
  await expect(page.locator('.sending')).toBeVisible();
  await expect(page.locator('.rest .ring')).toBeVisible();
  await settle(page);
  const bar = (await page.locator('.rest .ui-action-bar').boundingBox())!;
  const reps = (await page.getByRole('group', { name: /^Repetições/ }).boundingBox())!;
  expect(reps.y + reps.height).toBeLessThanOrEqual(bar.y);
});

test('segurar o mais repete a carga e soltar para; o teclado também soma', async ({
  page,
  context,
}) => {
  await launch(context, page);
  const load = fieldValue(page, 'Carga');
  await expect(load).toHaveValue('40');
  const more = page.getByRole('button', { name: 'Aumentar a carga', exact: true });
  await more.hover();
  await page.mouse.down();
  await page.clock.runFor(400 + 250);
  await page.mouse.up();
  await expect(load).toHaveValue('45');
  await page.clock.runFor(2000);
  await expect(load).toHaveValue('45');
  await more.focus();
  await page.keyboard.press('Enter');
  await expect(load).toHaveValue('47,5');
});

test('com menos movimento nada anda na série nem no descanso', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await launch(context, page);
  const moving = () =>
    page.evaluate(
      () =>
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
          .length,
    );
  await page.getByRole('button', { name: 'Aumentar a carga', exact: true }).click();
  expect(await moving()).toBe(0);
  await concludeSet(page);
  await expect(page.locator('.rest')).toBeVisible();
  expect(await moving()).toBe(0);
});

for (const scheme of ['light', 'dark'] as const) {
  test(`série e descanso em 360 px: acesso e alvos de 44 px (${scheme})`, async ({
    page,
    context,
  }) => {
    await page.setViewportSize({ width: 360, height: 664 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await launch(context, page);
    const check = async () => {
      await settle(page);
      await expectNoHorizontalScroll(page);
      await expectNoA11yViolations(page);
      expect(await smallTargets(page)).toEqual([]);
    };
    await check();
    await concludeSet(page);
    await expect(page.locator('.rest')).toBeVisible();
    await check();
    await page.clock.fastForward(125_000);
    await expect(page.locator('.rest.over')).toBeVisible();
    await check();
  });
}

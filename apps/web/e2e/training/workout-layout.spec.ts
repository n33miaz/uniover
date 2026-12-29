import { BrowserContext, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import {
  beginWorkout,
  installClock,
  menu,
  openSessionMenu,
  openToday,
  skipProgramChoice,
  stubDevice,
} from './support/today-pages';
import { seedBenchHistory, seedPastWorkout } from './support/today-seed';
import { SEED_EXERCISE_IDS, SEED_ROUTINE_IDS } from './support/training-seed';
import { openTraining, startTraining } from './support/training-pages';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** A caixa do texto em si (não a do elemento, que a grade pode encolher mais do que o texto). */
function textBox(page: Page, selector: string) {
  return page
    .locator(selector)
    .first()
    .evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const { left, right, top, bottom } = range.getBoundingClientRect();
      return { left, right, top, bottom };
    });
}

async function launch(context: BrowserContext, page: Page, width: number) {
  await page.setViewportSize({ width, height: 700 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installClock(page);
  await stubDevice(page, {});
  const server = await startTraining(context, page);
  seedBenchHistory(server);
  return server;
}

/** Abre a tela do dia (a lista dos exercícios) com um treino novo. */
async function openDay(page: Page): Promise<void> {
  await openToday(page);
  await page.getByRole('button', { name: 'Iniciar Treino', exact: true }).click();
  await skipProgramChoice(page);
  await expect(page.locator('app-workout-day .routine-name')).toBeVisible();
}

/** Abre o limite do treino e salva 45 minutos, o que faz aparecer o "Remover". */
async function saveWorkoutLimit(page: Page): Promise<void> {
  await page.getByText('Tempo máximo', { exact: true }).click();
  await page.getByLabel('Minutos').fill('45');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remover' })).toBeVisible();
}

/**
 * Quantas linhas os botões do limite ocupam. Os dois são lidos no mesmo quadro e pela posição no
 * layout: duas leituras seguidas de `boundingBox` podem pegar a tela em momentos diferentes.
 */
async function limitButtonLines(page: Page): Promise<number> {
  return page
    .locator('app-workout-day .session-limit .ui-btn')
    .evaluateAll((buttons) => new Set(buttons.map((b) => (b as HTMLElement).offsetTop)).size);
}

for (const width of [360, 412]) {
  test.describe(`telas do treino em ${width} px`, () => {
    test('a semana com treino hoje mantém "Ver Mês" na linha do recado', async ({
      page,
      context,
    }) => {
      const server = await launch(context, page, width);
      seedPastWorkout(server, 0, 60_000, [
        { exerciseId: SEED_EXERCISE_IDS.curl, weightKg: 30, reps: 10 },
      ]);
      await openToday(page);
      await expect(page.getByText('Tá pago!')).toBeVisible();
      const paid = await textBox(page, '.week-progress .paid');
      const link = await textBox(page, '.calendar-link');
      expect(link.top).toBeLessThan(paid.bottom);
    });

    test('os nomes dos campos da série não encostam nos botões e o valor cabe inteiro', async ({
      page,
      context,
    }) => {
      await launch(context, page, width);
      await openToday(page);
      await beginWorkout(page);
      const load = page.getByRole('group', { name: /^Carga/ }).getByRole('textbox');
      // Depois de sair do campo, 1002,5 aparece com o ponto de milhar: é a carga mais larga daqui.
      for (const value of ['102,5', '1002,5']) {
        await load.fill(value);
        await load.blur();
        const rows = await page.locator('app-live-session .stepper').evaluateAll((steppers) =>
          steppers.map((stepper) => {
            const range = document.createRange();
            range.selectNodeContents(stepper.querySelector('.label')!);
            const [minus, plus] = Array.from(stepper.querySelectorAll('.step'), (button) =>
              button.getBoundingClientRect(),
            );
            const field = stepper.querySelector('input')!;
            const name = range.getBoundingClientRect();
            return {
              // O nome fica entre os dois botões, em cima do valor.
              gap: Math.min(name.left - minus.right, plus.left - name.right),
              cut: field.scrollWidth - field.clientWidth,
            };
          }),
        );
        expect(rows).toHaveLength(2);
        for (const row of rows) {
          expect(row.gap).toBeGreaterThanOrEqual(4);
          expect(row.cut).toBeLessThanOrEqual(0);
        }
      }
    });

    test('o recado passageiro não segura o toque nos campos embaixo dele', async ({
      page,
      context,
    }) => {
      await launch(context, page, width);
      await openToday(page);
      await beginWorkout(page);
      await menu(page, /Pular Exercício/);
      const notice = page.locator('app-live-session .dock .notice');
      await expect(notice).toBeVisible();
      const hit = await notice.evaluate((element) => {
        const box = element.getBoundingClientRect();
        const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return element.contains(top);
      });
      expect(hit).toBe(false);
    });

    test('as duas ações de cada exercício do treino dividem uma linha', async ({
      page,
      context,
    }) => {
      await launch(context, page, width);
      await openDay(page);
      await openSessionMenu(page);
      await page.getByRole('button', { name: 'Exercícios do Treino' }).click();
      const row = page.getByRole('group', { name: 'Supino inclinado com halteres' });
      const finish = await row.getByRole('button', { name: 'Concluir Exercício' }).boundingBox();
      const similar = await row.getByRole('button', { name: 'Ver Similares' }).boundingBox();
      expect(similar!.y).toBe(finish!.y);
      expect(finish!.height).toBeLessThan(50);
    });

    test('a tela do dia: nome longo com reticências, novidades na linha dele e limite numa linha só', async ({
      page,
      context,
    }) => {
      const server = await launch(context, page, width);
      const [routine] = server.rows('routines').filter((row) => row.id === SEED_ROUTINE_IDS.a);
      server.seed('routines', [
        { ...routine, name: 'Treino de Peito, Ombros e Tríceps com Superséries e Cargas Altas' },
      ]);
      await openDay(page);
      const name = page.locator('app-workout-day .routine-name');
      const nameBox = (await name.boundingBox())!;
      expect(nameBox.x).toBeGreaterThanOrEqual(16);
      expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(width - 16);
      await expect(name).toHaveCSS('text-overflow', 'ellipsis');
      await expect(name).toHaveCSS('overflow-x', 'hidden');

      const news = page.getByRole('button', { name: 'Novidades no treino' });
      const newsBox = (await news.boundingBox())!;
      expect(newsBox.y).toBeLessThan(nameBox.y + nameBox.height);
      expect(newsBox.x).toBeGreaterThanOrEqual(nameBox.x + nameBox.width);

      await saveWorkoutLimit(page);
      expect(await limitButtonLines(page)).toBe(1);
      await expectNoHorizontalScroll(page);
    });

    test('o limite distingue um botão deslocado menos de um pixel de um que quebrou a linha', async ({
      page,
      context,
    }) => {
      await launch(context, page, width);
      await openDay(page);
      await saveWorkoutLimit(page);
      const remove = page.getByRole('button', { name: 'Remover' });
      // O desvio que a noturna leu entre os dois botões.
      await remove.evaluate((button) => (button.style.translate = '0 0.78125px'));
      expect(await limitButtonLines(page)).toBe(1);
      await remove.evaluate((button) => (button.style.flexBasis = '100%'));
      expect(await limitButtonLines(page)).toBe(2);
    });

    test('a ficha sem ilustração usa a mesma largura do botão principal', async ({
      page,
      context,
    }) => {
      await launch(context, page, width);
      await openTraining(page, `/treino/exercicios/${SEED_EXERCISE_IDS.plank}`);
      const figures = await page.locator('.muscle-figures').boundingBox();
      const action = await page
        .getByRole('button', { name: 'Adicionar a um Treino' })
        .boundingBox();
      expect(figures!.width).toBeCloseTo(action!.width, 0);
    });
  });
}

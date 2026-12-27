import { BrowserContext, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { beginWorkout, installClock, openToday, stubDevice } from './support/today-pages';
import { HOURS, seedBenchHistory, seedOpenElsewhere } from './support/today-seed';
import { openTraining, startTraining, trainingDbName } from './support/training-pages';
import type { TrainingServer } from './support/training-server';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** A semana é sempre o primeiro bloco de Hoje, em qualquer estado do dia, e o botão de iniciar cabe abaixo dela. */

type Seed = { routines?: boolean; catalog?: boolean };

async function launch(context: BrowserContext, page: Page, seed: Seed = {}) {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installClock(page);
  await stubDevice(page, {});
  return startTraining(context, page, seed);
}

/** Um programa para a tela sugerir. Ele só treina amanhã: escolhido, hoje é descanso. */
function seedProgram(server: TrainingServer): void {
  server.templates = {
    items: [
      {
        id: 'divisao-teste',
        name: 'Divisão de teste',
        description: 'Um treino por semana.',
        routines: [
          {
            name: 'Treino de amanhã',
            weekdays: [(new Date().getDay() + 1) % 7],
            items: [
              {
                exerciseSlug: 'supino-reto-com-barra',
                targetSets: 2,
                repMin: 8,
                repMax: 12,
                restSeconds: 60,
                supersetGroup: null,
              },
            ],
          },
        ],
      },
    ],
  };
}

/** Os blocos de Hoje, de cima para baixo: o que cada um é e onde começa e termina. */
function blocks(page: Page) {
  return page.locator('.home').evaluate((home) =>
    Array.from(
      home.querySelectorAll(
        '.week, .routine, .suggest, .links, .home > .actions, .ui-notice.failed',
      ),
      (node) => {
        const { top, bottom } = node.getBoundingClientRect();
        const name = ['week', 'routine', 'suggest', 'links', 'actions', 'failed'].find((kind) =>
          node.classList.contains(kind),
        )!;
        return { name, top, bottom };
      },
    ).sort((a, b) => a.top - b.top),
  );
}

const STATES: readonly {
  name: string;
  seed?: Seed;
  prepare?: (server: TrainingServer) => void;
  open?: (page: Page) => Promise<void>;
  card: string;
  /** Sem programa da semana, a tela sugere um. */
  suggests?: boolean;
}[] = [
  {
    name: 'dia com treino',
    prepare: (server) => {
      seedBenchHistory(server);
      seedProgram(server);
    },
    card: 'Treino A · Peito e tríceps',
    suggests: true,
  },
  {
    name: 'dia sem plano',
    seed: { routines: false },
    prepare: seedProgram,
    card: 'Sem Rotinas Ainda',
    suggests: true,
  },
  {
    name: 'dia de descanso',
    seed: { routines: false },
    prepare: seedProgram,
    open: async (page) => {
      await openToday(page, { history: false });
      await page
        .locator('app-program-suggestion')
        .getByRole('button', { name: /Divisão de teste/ })
        .click();
    },
    card: 'Dia de Descanso',
  },
  {
    name: 'treino aberto em outro aparelho',
    prepare: (server) => seedOpenElsewhere(server, HOURS.three),
    card: 'Treino Aberto em Outro Aparelho',
  },
  {
    name: 'catálogo que não chegou',
    seed: { catalog: false, routines: false },
    prepare: (server) => (server.offline = true),
    card: 'O Catálogo Ainda Não Chegou',
  },
];

for (const state of STATES) {
  test(`a semana é o primeiro bloco: ${state.name}`, async ({ page, context }) => {
    const server = await launch(context, page, state.seed);
    state.prepare?.(server);
    await (state.open?.(page) ?? openToday(page, { history: false }));
    await expect(page.locator('.routine').getByRole('heading', { name: state.card })).toBeVisible();
    await settle(page);

    if (state.suggests) await expect(page.locator('.suggest')).toBeVisible();
    const found = await blocks(page);
    expect(found.slice(0, 2).map((block) => block.name)).toEqual(['week', 'routine']);
    expect(found[1].top).toBeGreaterThan(found[0].bottom);
    // A sugestão de programa chega depois: ela é o último bloco e não empurra nada.
    if (state.suggests) {
      expect(found.at(-1)!.name).toBe('suggest');
    }
    // Quem lê com o teclado ou o leitor de tela encontra a mesma ordem.
    expect(
      await page
        .locator('.home > *')
        .first()
        .evaluate((node) => node.localName),
    ).toBe('app-week-calendar');
  });
}

test('a semana fica acima também do aviso de treino recusado e do treino em andamento', async ({
  page,
  context,
}) => {
  const server = await launch(context, page);
  seedBenchHistory(server);
  server.failNext({
    method: 'PUT',
    path: /^sessions\/[^/]+$/,
    status: 409,
    problem: 'session-already-open',
    times: 1,
  });
  await openToday(page);
  await beginWorkout(page);
  await page.locator('app-page-top-bar .back').click();
  await expect(page.locator('app-workout-day .exercise.suggested')).toBeVisible();
  await page.locator('app-page-top-bar .back').click();
  await expect(page.getByRole('button', { name: 'Continuar Treino' })).toBeVisible();
  await expect(page.getByText('O servidor não aceitou um treino')).toBeVisible();
  await settle(page);
  expect((await blocks(page)).map((block) => block.name).slice(0, 3)).toEqual([
    'week',
    'failed',
    'routine',
  ]);
});

/**
 * Outra aba segura o banco do Treino numa transação de escrita: a leitura de Hoje espera, e a forma de espera fica na tela
 * até a aba soltar.
 */
async function holdDatabase(context: BrowserContext, page: Page): Promise<() => Promise<void>> {
  const holder = await context.newPage();
  await holder.goto(new URL('/manifest.webmanifest', page.url()).href);
  await holder.evaluate(
    (name) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const stores = Array.from(db.objectStoreNames);
          const store = db.transaction(stores, 'readwrite').objectStore(stores[0]);
          const keep = () => {
            if ((window as unknown as { released?: boolean }).released) return db.close();
            store.count().onsuccess = keep;
          };
          keep();
          resolve();
        };
      }),
    trainingDbName(),
  );
  await page.bringToFront();
  return async () => {
    await holder.evaluate(
      () => void ((window as unknown as { released: boolean }).released = true),
    );
  };
}

test('a espera já tem a semana em cima, e nada pula quando a leitura termina', async ({
  page,
  context,
}) => {
  const server = await launch(context, page);
  seedBenchHistory(server);
  await openToday(page);
  await expect(page.getByRole('button', { name: 'Iniciar Treino' })).toBeEnabled();

  const release = await holdDatabase(context, page);
  await page.goto('/treino');
  const wait = page.locator('app-today-skeleton');
  await expect(wait.locator('.ui-skeleton').first()).toBeVisible();
  await expect(page.locator('#boot-skeleton, app-update-skeleton .bs-root')).toHaveCount(0);
  await settle(page);
  const top = (selector: string) =>
    page
      .locator(selector)
      .first()
      .evaluate((node) => {
        const box = node.getBoundingClientRect();
        return { top: Math.round(box.top), height: Math.round(box.height) };
      });
  const weekBefore = await top('.sk-week, .week');
  const cardBefore = await top('.sk-card');
  expect(weekBefore.top + weekBefore.height).toBeLessThan(cardBefore.top);

  await release();
  await expect(page.locator('.routine .go')).toBeVisible();
  await settle(page);
  const near = (now: number, before: number, what: string) =>
    expect(Math.abs(now - before), `${what}: ${before} -> ${now}`).toBeLessThanOrEqual(1);
  const week = await top('.week');
  const card = await top('.routine');
  near(week.top, weekBefore.top, 'topo da semana');
  near(week.height, weekBefore.height, 'altura da semana');
  near(card.top, cardBefore.top, 'topo do cartão do dia');
  near(card.height, cardBefore.height, 'altura do cartão do dia');
});

for (const [width, height] of [
  [390, 664],
  [360, 640],
] as const) {
  test(`em ${width} x ${height} "Iniciar Treino" cabe inteiro na primeira tela, com a semana acima`, async ({
    page,
    context,
  }) => {
    const server = await launch(context, page);
    await page.setViewportSize({ width, height });
    seedBenchHistory(server);
    await openToday(page);
    const start = page.getByRole('button', { name: 'Iniciar Treino' });
    await expect(start).toBeEnabled();
    await settle(page);
    const button = (await start.boundingBox())!;
    const week = (await page.locator('.week').boundingBox())!;
    const tabs = (await page.locator('app-tab-bar').boundingBox())!;
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    expect(week.y).toBeGreaterThan(0);
    expect(week.y + week.height).toBeLessThan(button.y);
    expect(button.height).toBeGreaterThanOrEqual(60);
    expect(button.y + button.height).toBeLessThanOrEqual(tabs.y);
    await expectNoHorizontalScroll(page);
  });
}

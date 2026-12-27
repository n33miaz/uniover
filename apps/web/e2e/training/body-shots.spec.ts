import { join } from 'node:path';
import type { BrowserContext, Page } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { READY, mockPcApi } from '../pc/pc-mock';
import { settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { dotnetInstant, type TrainingServer } from './support/training-server';
import { openTraining, startTraining } from './support/training-pages';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({
  serviceWorkers: 'block',
  timezoneId: 'America/Sao_Paulo',
  locale: 'pt-BR',
  viewport: { width: 390, height: 664 },
});

/**
 * Capturas de cada estado do Corpo, das avaliações e do diário, nos dois temas, com dados de teste. Vão para
 * `test-results/training-body`; para revisar a mão, aponte `TRAINING_SHOTS_DIR` para outra pasta. Sem a pasta indicada só
 * entram as essenciais.
 */
const DIR = process.env['TRAINING_SHOTS_DIR'] ?? 'test-results/training-body';
const ESSENTIAL = new Set(['corpo-dados', 'diario-dados']);

const isoDay = (daysAgo: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo' }).format(
    Date.now() - daysAgo * 86_400_000,
  );
const uuid = (group: number, index: number) =>
  `4${group}000000-0000-4000-8000-${String(index).padStart(12, '0')}`;

/** Pesagens de três meses, duas medições com os dois lados, o perfil e o dia de hoje no diário. */
function seedBody(server: TrainingServer): void {
  const weights = [84.6, 84.2, 84.3, 83.7, 83.4, 83.5, 82.9, 82.6, 82.8, 82.4];
  server.seed(
    'body-entries',
    weights.map((weightKg, index) => ({
      id: uuid(1, index),
      measuredOn: isoDay((weights.length - 1 - index) * 9),
      weightKg,
    })),
  );
  const measures = (id: number, daysAgo: number, grow: number) => ({
    id: uuid(2, id),
    measuredOn: isoDay(daysAgo),
    chestCm: 98 + grow,
    waistCm: 86 - grow,
    abdomenCm: 88 - grow,
    armRightCm: 35 + grow / 2,
    armLeftCm: 33.5 + grow / 2,
    thighRightCm: 57,
    thighLeftCm: 57.2,
    calfRightCm: 38,
    bodyFatPct: 17 - grow / 2,
    fatMethod: 'bioimpedance',
  });
  server.seed('body-entries', [measures(1, 40, 0), measures(2, 6, 2)]);
  server.seed('body-profile', [
    {
      id: 'me',
      heightCm: 180,
      birthDate: '1995-06-15',
      sex: 'male',
      activityFactor: 1.55,
      clientUpdatedAt: dotnetInstant(Date.now() - 86_400_000),
    },
  ]);
  const meal = (
    index: number,
    mealType: string,
    name: string,
    quantityG: number,
    kcal: number,
  ) => ({
    id: uuid(3, index),
    eatenOn: isoDay(0),
    eatenAt: null,
    mealType,
    foodId: null,
    name,
    quantityG,
    kcal,
    proteinG: Math.round(kcal / 20),
    carbG: Math.round(kcal / 9),
    fatG: Math.round(kcal / 40),
    note: index === 2 ? 'sem açúcar' : null,
  });
  server.seed('meals', [
    meal(1, 'breakfast', 'Pão integral com ovo', 140, 310),
    meal(2, 'breakfast', 'Café com leite', 200, 95),
    meal(3, 'lunch', 'Arroz, feijão e frango grelhado', 420, 640),
  ]);
}

interface Scene {
  readonly name: string;
  readonly seed?: boolean;
  readonly open: (page: Page, server: TrainingServer) => Promise<void>;
}

const dialog = (page: Page) => page.getByRole('dialog').last();

async function openBody(page: Page, view?: 'Registros' | 'Fotos'): Promise<void> {
  await openTraining(page, '/treino/corpo');
  await page.getByRole('button', { name: 'Entendi' }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  if (view) await page.getByRole('button', { name: view, exact: true }).click();
}

const openDiary = async (page: Page) => {
  await openTraining(page, '/treino/alimentacao');
  await expect(page.locator('app-loading-frame')).toHaveCount(0);
};

/** O formulário do diário mora numa folha, que o botão do dia abre. */
async function openMealForm(page: Page): Promise<void> {
  await openDiary(page);
  await page.getByRole('button', { name: 'Adicionar Refeição' }).click();
}

/** Segura a primeira leitura do servidor: a tela fica na forma de espera. */
const hold = (page: Page) => page.route('**/api/v1/training/**', () => undefined);

const scrollTo = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((node) => {
      window.scrollBy(0, node.getBoundingClientRect().top - 72);
    });

const REPORT = {
  assessedOn: '2026-04-05',
  origin: 'Clínica de teste',
  professional: 'Profissional de teste',
  statedGoal: 'Ganhar força',
  measurements: [
    { type: 'weight', reportedValue: 82.4, unit: 'kg', kind: 'measured', method: 'balança' },
    { type: 'chest', reportedValue: 98, unit: 'cm', kind: 'measured', method: 'fita' },
    { type: 'arm-contracted', reportedValue: 35, unit: 'cm', kind: 'measured', side: 'right' },
    { type: 'body-fat', reportedValue: 16.9, unit: '%', kind: 'calculated' },
  ],
};

async function pickReport(page: Page): Promise<void> {
  await openTraining(page, '/treino/corpo/avaliacoes/importar');
  await page.locator('#assessment-file').setInputFiles({
    name: 'avaliacao.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ exportType: 'physical-assessment', assessment: REPORT })),
  });
  await expect(page.locator('.candidate').first()).toBeVisible();
}

async function openReport(page: Page): Promise<void> {
  await pickReport(page);
  const all = page.getByRole('button', { name: 'Selecionar Tudo' });
  await all.click();
  await page.getByRole('button', { name: 'Confirmar Campos Selecionados' }).click();
  await expect(page).toHaveURL(/\/avaliacoes\/[0-9a-f-]{36}$/);
}

const SCENES: readonly Scene[] = [
  {
    name: 'corpo-carregando',
    open: async (page) => {
      await hold(page);
      await openTraining(page, '/treino/corpo');
      await expect(page.locator('app-loading-frame').first()).toBeVisible();
    },
  },
  { name: 'corpo-primeira-vez', open: (page) => openTraining(page, '/treino/corpo') },
  { name: 'corpo-vazio', open: (page) => openBody(page) },
  { name: 'corpo-dados', seed: true, open: (page) => openBody(page) },
  {
    name: 'corpo-dados-grafico',
    seed: true,
    open: async (page) => {
      await openBody(page);
      await scrollTo(page, 'app-progress-line-chart');
    },
  },
  {
    name: 'corpo-dados-mapa',
    seed: true,
    open: async (page) => {
      await openBody(page);
      await scrollTo(page, 'app-body-map-panel');
    },
  },
  {
    name: 'corpo-dados-fim',
    seed: true,
    open: async (page) => {
      await openBody(page);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    },
  },
  {
    name: 'corpo-sem-rede',
    seed: true,
    open: async (page, server) => {
      await openBody(page);
      server.offline = true;
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await expect(page.locator('app-page-top-bar .ring')).toHaveAttribute('data-state', 'offline');
    },
  },
  { name: 'corpo-registros', seed: true, open: (page) => openBody(page, 'Registros') },
  {
    name: 'corpo-registros-meta',
    seed: true,
    open: async (page) => {
      await openBody(page, 'Registros');
      await scrollTo(page, 'app-body-energy-panel');
    },
  },
  { name: 'corpo-fotos-vazio', open: (page) => openBody(page, 'Fotos') },
  {
    name: 'corpo-fotos',
    open: async (page) => {
      await openBody(page, 'Fotos');
      for (const color of ['#457b62', '#8a5200']) {
        const image = await page.evaluate((fill) => {
          const canvas = document.createElement('canvas');
          canvas.width = 300;
          canvas.height = 400;
          const context = canvas.getContext('2d')!;
          context.fillStyle = fill;
          context.fillRect(0, 0, 300, 400);
          return canvas.toDataURL('image/png').split(',')[1];
        }, color);
        const cards = page.locator('.photo-card');
        const before = await cards.count();
        await page.locator('app-body-photo-panel input[type="file"]').setInputFiles({
          name: 'progresso.png',
          mimeType: 'image/png',
          buffer: Buffer.from(image, 'base64'),
        });
        await expect(cards).toHaveCount(before + 1);
      }
    },
  },
  {
    name: 'folha-peso',
    seed: true,
    open: async (page) => {
      await openBody(page);
      await page.getByRole('button', { name: 'Registrar Peso' }).click();
    },
  },
  {
    name: 'folha-peso-editar',
    seed: true,
    open: async (page) => {
      await openBody(page, 'Registros');
      await page
        .getByRole('button', { name: /^Editar pesagem/ })
        .first()
        .click();
    },
  },
  {
    name: 'folha-perfil',
    seed: true,
    open: async (page) => {
      await openBody(page, 'Registros');
      const profile = page.locator('app-body-section').nth(1);
      await profile.locator('.toggle').click();
      await profile.getByRole('button', { name: 'Editar Perfil' }).click();
    },
  },
  {
    name: 'folha-medidas',
    seed: true,
    open: async (page) => {
      await openBody(page);
      await page.getByRole('button', { name: /^Medidas\b/ }).click();
    },
  },
  {
    name: 'folha-medidas-fim',
    seed: true,
    open: async (page) => {
      await openBody(page);
      await page.getByRole('button', { name: /^Medidas\b/ }).click();
      await settle(page);
      await dialog(page).evaluate((node) => node.scrollTo(0, node.scrollHeight));
    },
  },
  {
    name: 'folha-regiao',
    seed: true,
    open: async (page) => {
      await openBody(page);
      await page.locator('app-body-map-panel .region', { hasText: /Braços/ }).click();
    },
  },
  {
    name: 'avaliacoes-vazio',
    open: (page) => openTraining(page, '/treino/corpo/avaliacoes'),
  },
  {
    name: 'avaliacoes-dados',
    open: async (page) => {
      await openReport(page);
      await openTraining(page, '/treino/corpo/avaliacoes');
      await expect(page.locator('.record')).toHaveCount(1);
    },
  },
  { name: 'avaliacao-detalhe', open: openReport },
  {
    name: 'avaliacao-detalhe-fim',
    open: async (page) => {
      await openReport(page);
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    },
  },
  {
    name: 'avaliacao-levar-medidas',
    open: async (page) => {
      await openReport(page);
      await page.getByRole('button', { name: /Levar Medidas ao Corpo/ }).click();
      await expect(page.locator('.transfer-option').first()).toBeVisible();
      await scrollTo(page, 'app-assessment-body-transfer-panel');
    },
  },
  {
    name: 'avaliacao-nova',
    open: (page) => openTraining(page, '/treino/corpo/avaliacoes/nova'),
  },
  {
    name: 'avaliacao-nova-medida',
    open: async (page) => {
      await openTraining(page, '/treino/corpo/avaliacoes/nova');
      await page.getByRole('button', { name: 'Adicionar Medida' }).click();
      await page.getByRole('combobox', { name: 'Medida' }).fill('Tórax');
      await page.getByLabel('Valor').fill('98');
      await scrollTo(page, '.measure-row');
    },
  },
  {
    name: 'avaliacao-importar',
    open: (page) => openTraining(page, '/treino/corpo/avaliacoes/importar'),
  },
  { name: 'avaliacao-importar-previa', open: pickReport },
  {
    name: 'diario-carregando',
    open: async (page) => {
      await page.addInitScript(() => {
        const original = Object.getOwnPropertyDescriptor(IDBRequest.prototype, 'onsuccess')!;
        Object.defineProperty(IDBRequest.prototype, 'onsuccess', {
          ...original,
          set(this: IDBRequest, handler: IDBRequest['onsuccess']) {
            const source = this.source;
            const held = source instanceof IDBIndex && source.name === 'eatenOn';
            original.set!.call(this, held ? null : handler);
          },
        });
      });
      await openTraining(page, '/treino/alimentacao');
      await expect(page.locator('app-food-diary-skeleton')).toBeVisible();
    },
  },
  { name: 'diario-vazio', open: openDiary },
  {
    name: 'diario-dados',
    seed: true,
    open: async (page) => {
      await openDiary(page);
      await expect(page.locator('.meal-group')).toHaveCount(2);
    },
  },
  {
    name: 'diario-sem-rede',
    seed: true,
    open: async (page, server) => {
      await openDiary(page);
      await expect(page.locator('.meal-group')).toHaveCount(2);
      server.offline = true;
      await page.evaluate(() => window.dispatchEvent(new Event('offline')));
      await expect(page.locator('app-page-top-bar .ring')).toHaveAttribute('data-state', 'offline');
    },
  },
  {
    name: 'diario-adicionar',
    open: openMealForm,
  },
  {
    name: 'diario-livre',
    open: async (page) => {
      await openMealForm(page);
      await page.getByRole('button', { name: 'Lançamento Livre' }).click();
    },
  },
  {
    name: 'diario-editar',
    seed: true,
    open: async (page) => {
      await openDiary(page);
      await page.getByRole('button', { name: /^Editar Café com leite/ }).click();
    },
  },
];

async function capture(page: Page, name: string, scheme: string): Promise<void> {
  await settle(page);
  await screenshot(page, join(DIR, `${name}-${scheme}.png`));
}

async function start(context: BrowserContext, page: Page, seed = false) {
  const server = await startTraining(context, page);
  if (seed) seedBody(server);
  return server;
}

for (const scheme of ['light', 'dark'] as const) {
  test.describe(`Corpo, avaliações e diário, tema ${scheme}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    });

    for (const scene of SCENES) {
      if (!process.env['TRAINING_SHOTS_DIR'] && !ESSENTIAL.has(scene.name)) continue;
      test(`captura ${scene.name} no tema ${scheme}`, async ({ page, context }) => {
        const server = await start(context, page, scene.seed);
        await scene.open(page, server);
        await capture(page, scene.name, scheme);
      });
    }

    if (process.env['REFERENCE_SHOTS']) {
      for (const [name, path] of [
        ['tv', '/tv'],
        ['pc', '/pc'],
        ['inicio', '/'],
        ['ajustes', '/ajustes'],
      ] as const) {
        test(`referência ${name} no tema ${scheme}`, async ({ page, context }) => {
          const identity = await mockIdentityApi(context);
          identity.loggedIn = true;
          await mockTvApi(context, identity);
          const pc = await mockPcApi(context, identity);
          pc.status = { ...READY };
          await installFakeEventSource(page);
          await page.goto(path);
          await expect(page.locator('main')).toBeVisible();
          await page.waitForLoadState('networkidle');
          await capture(page, name, scheme);
        });
      }
      test(`referência treino no tema ${scheme}`, async ({ page, context }) => {
        await start(context, page);
        await openTraining(page, '/treino');
        await expect(page.getByRole('button', { name: 'Iniciar Treino' })).toBeVisible();
        await capture(page, 'treino', scheme);
      });
    }
  });
}

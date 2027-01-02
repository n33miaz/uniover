import type { BrowserContext, Locator, Page } from '@playwright/test';
import { type IdentityMock, mockIdentityApi } from '../../auth/identity-mock';
import { type ClimateMock, mockClimateApi } from '../../climate-mock';
import { expect } from '../../fixtures';
import { settle } from '../../screens/screen-helpers';
import { type ShoppingMock, mockShoppingApi } from '../../shopping/shopping-mock';
import { seedTraining } from '../../training/support/training-seed';
import { countRows } from '../../training/support/training-pages';
import { seedOpenElsewhere, seedPastWorkout, HOURS } from '../../training/support/today-seed';
import { type TrainingServer, mockTrainingApi } from '../../training/support/training-server';
import { installFakeEventSource, mockTvApi } from '../../tv/tv-mock';
import { CLEANING, type FakeRobots, ROOM, installFakeVacuum } from '../../vacuum-mock';
import { mockHomeDevices } from '../home-devices';
import { barIcon, bringModule } from '../open-module';

export interface House {
  readonly context: BrowserContext;
  readonly page: Page;
  readonly identity: IdentityMock;
  readonly training: TrainingServer;
  readonly shopping: ShoppingMock;
  readonly climate: ClimateMock;
}

/** Everything behind the home, made up. The robots live in the page, so they are chosen before it opens. */
export async function setUpHouse(
  context: BrowserContext,
  page: Page,
  robots: FakeRobots = { units: [ROOM] },
): Promise<House> {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  identity.soonModules = [];
  await mockHomeDevices(context, identity, await mockTvApi(context, identity));
  await installFakeEventSource(page);
  await installFakeVacuum(context, robots);
  const [training, shopping, climate] = [
    await mockTrainingApi(context),
    await mockShoppingApi(context, identity),
    await mockClimateApi(context),
  ];
  return { context, page, identity, training, shopping, climate };
}

/** What a module has in its card, once that card is the one in front. */
export const slotOf = (page: Page, module: string): Locator =>
  page.locator(`article.card.current[data-module="${module}"] app-home-card-slot`);

/** The home with every icon in its place: the one that connects a PC comes late and would move the others under a tap. */
export async function openHome(page: Page): Promise<void> {
  await page.goto('/');
  await expect(barIcon(page, 'connect-pc')).toBeVisible();
  await settle(page);
}

/** The home with the card of a module in front, and what the module puts in it already drawn. */
export async function openCard(page: Page, module: string): Promise<Locator> {
  await openHome(page);
  await bringModule(page, module);
  await expect(page.locator('article.card.current')).toHaveAttribute('data-module', module);
  const slot = slotOf(page, module);
  await expect(slot.locator('p').first()).toBeAttached();
  return slot;
}

/** The module reads the account once, as it does on its first visit, and the device keeps it. */
export async function visitTraining(page: Page, routines = 1): Promise<void> {
  await page.goto('/treino');
  // The app opens its database first: counting before it would leave an empty one in its place.
  await expect(page.getByRole('heading', { name: 'Esta Semana', exact: true })).toBeVisible();
  await expect.poll(() => countRows(page, 'exercises'), { timeout: 20_000 }).toBeGreaterThan(0);
  await expect.poll(() => countRows(page, 'routines')).toBeGreaterThanOrEqual(routines);
}

const LONG_WORKOUT = 'Peito, ombros e tríceps com ênfase na parte de cima e alongamento no fim';
const LONG_ITEM = 'Macarrão integral parafuso sem glúten da prateleira de baixo do corredor';
export const LONG_ROOM = 'Ar-condicionado do quarto de hóspedes do andar de cima, lado da varanda';

/** A weekly program with one workout, `ahead` days from today. */
export function seedProgram(server: TrainingServer, ahead = 0, name = 'Peito e Tríceps'): void {
  seedTraining(server);
  const weekday = ((new Date().getDay() + ahead + 6) % 7) + 1;
  const [first, second] = server.rows('routines');
  server.seed('routines', [
    { ...first, name, programId: 'semana', weekdays: [weekday] },
    { ...second, active: false },
  ]);
  server.seed('program', [
    {
      id: 'active',
      programId: 'semana',
      clientUpdatedAt: new Date().toISOString(),
      deleted: false,
    },
  ]);
}

function seedList(shopping: ShoppingMock, ...names: string[]): void {
  names.forEach((name, at) => {
    shopping.put('product', `p${at}`, { name, section: '', unit: null, deleted: false });
    shopping.put('listItem', `l${at}`, {
      productId: `p${at}`,
      quantity: at === 1 ? 2 : 1,
      needed: true,
      deleted: false,
    });
  });
}
export const seedItems = (shopping: ShoppingMock) =>
  seedList(shopping, 'Banana', 'Pão Francês', 'Leite', 'Café', 'Detergente', 'Sabonete');

/** One state of a card: how the house gets there, and the words that prove it is the one on the screen. */
export interface CardState {
  readonly module: 'training' | 'shopping' | 'climate' | 'vacuum';
  readonly name: string;
  readonly says: string | RegExp;
  readonly robots?: FakeRobots;
  readonly before?: (house: House) => Promise<void> | void;
}

const climate = (
  name: string,
  says: string | RegExp,
  change: (mock: ClimateMock) => void,
): CardState => ({ module: 'climate', name, says, before: ({ climate }) => change(climate) });
const first = (mock: ClimateMock, unit: object, state: object = {}) => {
  mock.units[0] = { ...mock.units[0], ...unit, state: { ...mock.units[0].state, ...state } };
};
const vacuum = (name: string, says: string | RegExp, robots: FakeRobots): CardState => ({
  module: 'vacuum',
  name,
  says,
  robots: { units: [ROOM], ...robots },
});
const cut = (context: BrowserContext, path: string) =>
  context.route(path, (route) => route.abort('internetdisconnected'));

export const STATES: readonly CardState[] = [
  {
    module: 'training',
    name: 'first-use',
    says: 'Abra o Treino uma Vez',
  },
  {
    module: 'training',
    name: 'no-routine',
    says: 'Sem Rotinas Ainda',
    before: async ({ page, training }) => {
      seedTraining(training, { routines: false });
      await visitTraining(page, 0);
    },
  },
  {
    module: 'training',
    name: 'today',
    says: /Peito e Tríceps.*3 exercícios · 1 treino na semana.*Começar/,
    before: async ({ page, training }) => {
      seedProgram(training);
      await seedEarlierWorkout(training);
      await visitTraining(page);
      await expect.poll(() => countRows(page, 'sets')).toBeGreaterThan(0);
    },
  },
  {
    module: 'training',
    name: 'today-offline-long-name',
    says: /Peito, ombros.*Começar/,
    before: async ({ page, training, context }) => {
      seedProgram(training, 0, LONG_WORKOUT);
      await visitTraining(page);
      await cut(context, '**/api/v1/training/**');
    },
  },
  {
    module: 'training',
    name: 'rest-day',
    says: /Dia de Descanso.*Peito e Tríceps.*Próximo: /,
    before: async ({ page, training }) => {
      seedProgram(training, 3);
      await visitTraining(page);
    },
  },
  {
    module: 'training',
    name: 'running',
    says: /Treino em Andamento.*Peito e Tríceps.*0 de 10 séries.*Continuar/,
    before: async ({ page, training }) => {
      seedProgram(training);
      await visitTraining(page);
      await page.getByRole('button', { name: 'Iniciar Treino' }).click();
      await expect(page.locator('app-workout-day')).toBeVisible();
    },
  },
  {
    module: 'training',
    name: 'open-elsewhere',
    says: 'Treino Aberto em Outro Aparelho',
    before: async ({ page, training }) => {
      seedProgram(training);
      seedOpenElsewhere(training, HOURS.three);
      await visitTraining(page);
      await expect.poll(() => countRows(page, 'sessions')).toBeGreaterThan(0);
    },
  },
  { module: 'shopping', name: 'empty', says: 'Lista Vazia' },
  {
    module: 'shopping',
    name: 'items',
    says: /6 para comprar.*Banana.*Pão Francês 2/,
    before: ({ shopping }) => seedItems(shopping),
  },
  {
    module: 'shopping',
    name: 'long-names',
    says: /3 para comprar/,
    before: ({ shopping }) => seedList(shopping, LONG_ITEM, `${LONG_ITEM} 2`, `${LONG_ITEM} 3`),
  },
  {
    module: 'shopping',
    name: 'offline',
    says: /6 para comprar · Sem sinal/,
    before: async ({ page, shopping }) => {
      seedItems(shopping);
      await page.goto('/compras/lista');
      await expect(page.getByText('Banana', { exact: true })).toBeVisible();
      await sayOffline(page);
    },
  },
  {
    module: 'shopping',
    name: 'first-use-offline',
    says: /Sem sinal.*A sua lista aparece quando a internet voltar/,
    before: ({ page }) => sayOffline(page),
  },
  {
    module: 'shopping',
    name: 'not-opened',
    says: 'Não foi possível abrir a lista neste aparelho.',
    before: ({ page }) =>
      page.addInitScript(() => {
        const open = IDBFactory.prototype.open;
        IDBFactory.prototype.open = function (name: string, version?: number) {
          if (name.includes('shopping')) throw new DOMException('blocked', 'UnknownError');
          return open.call(this, name, version);
        };
      }),
  },
  climate('on', /Sala.*Frio · Ambiente 27°.*22°/, () => undefined),
  climate('off', /Desligado · Ambiente 27°.*Ligar/, (mock) => first(mock, {}, { power: false })),
  climate('no-degrees', /Seco · Ambiente 27°/, (mock) => {
    const can = { ...mock.units[0].can, min: null, max: null, step: null };
    first(mock, { can }, { mode: 'dry', target: null });
  }),
  climate('degrees-not-told', /Frio.*--/, (mock) =>
    first(mock, {}, { target: null, current: null }),
  ),
  climate('long-name', /Ar-condicionado do quarto/, (mock) => first(mock, { name: LONG_ROOM })),
  climate('unit-offline', /Ar sem Conexão.*Sala/, (mock) => first(mock, { online: false })),
  climate('not-connected', 'Ar Ainda Não Conectado', (mock) => {
    mock.connection = 'none';
    mock.units = [];
  }),
  climate('brand-busy', 'Pedidos Demais', (mock) => {
    mock.connection = 'busy';
    mock.units = [];
  }),
  climate('no-unit', 'Nenhum Ar Encontrado', (mock) => void (mock.units = [])),
  {
    module: 'climate',
    name: 'no-network',
    says: /Ar Indisponível.*Sem resposta do servidor/,
    before: async ({ page, context }) => {
      await page.goto('/');
      await expect(page.locator('[data-card="climate"]')).toBeAttached();
      await cut(context, '**/api/v1/climate/**');
    },
  },
  vacuum('at-base', /Smart 700.*Carregando · Bateria 82%.*Limpar/, {}),
  vacuum('cleaning', /Limpando · Bateria 64%.*Pausar.*Voltar à Base/, { state: CLEANING }),
  vacuum('robot-error', /Erro do robô: Roda Esquerda no Ar/, {
    state: { error: 'leftWheelUp', cleaning: false, state: 'paused' },
  }),
  vacuum('long-name', /Aspirador com base/, {
    units: [
      { ...ROOM, name: 'Aspirador com base autolimpante do andar de baixo, perto da escada' },
    ],
    state: CLEANING,
  }),
  vacuum('no-robot', 'Nenhum Robô Conectado', { units: [] }),
  vacuum('unreachable', 'Robô sem Conexão', { fails: { state: 'unreachable' } }),
  vacuum('no-wifi', 'Celular sem Wi-Fi', { fails: { state: 'no_network' } }),
  vacuum('no-permission', 'Falta uma Permissão', { fails: { state: 'permission' } }),
];

/** A workout of this week, finished before today; on a Sunday, the first day of the week, it is of today. */
function seedEarlierWorkout(server: TrainingServer): void {
  const sunday = new Date().getDay() === 0;
  seedPastWorkout(server, 7, sunday ? HOURS.one : 24 * HOURS.one, [
    { exerciseId: server.rows('exercises')[0].id, weightKg: 40, reps: 10 },
  ]);
}

/** The browser says that there is no network, from the next page on; what the test serves keeps coming. */
const sayOffline = (page: Page) =>
  page.addInitScript(() =>
    Object.defineProperty(Navigator.prototype, 'onLine', { get: () => false, configurable: true }),
  );

/** Opens the home in a state and waits for the words that prove it. */
export async function openState(context: BrowserContext, page: Page, state: CardState) {
  const house = await setUpHouse(context, page, state.robots);
  await state.before?.(house);
  const slot = await openCard(page, state.module);
  await expect(slot).toContainText(state.says);
  await settle(page);
  return { house, slot };
}

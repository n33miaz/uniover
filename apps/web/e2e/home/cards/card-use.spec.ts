import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures';
import { settle } from '../../screens/screen-helpers';
import { calls } from '../../vacuum-mock';
import { barIcon, bringModule } from '../open-module';
import {
  openCard,
  openHome,
  seedItems,
  seedProgram,
  setUpHouse,
  slotOf,
  visitTraining,
} from './cards-kit';

// The routes of Playwright mock the API and do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

const MODULES = ['training', 'shopping', 'climate', 'vacuum'] as const;
const key = (page: Page, name: string) =>
  page.locator('article.card.current').getByRole('button', { name, exact: true });

test('each card asks only while it is in front, and only what its module asks', async ({
  context,
  page,
}) => {
  const house = await setUpHouse(context, page);
  const asked: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (/\/v1\/(training|shopping|climate)\//.test(path)) asked.push(path.split('/v1/')[1]);
  });
  await openHome(page);
  // The home asks once a day whether the account has the module, and that is not the card.
  await expect(barIcon(page, 'climate')).toBeVisible();
  expect(asked.filter((path) => !path.startsWith('climate'))).toEqual([]);
  expect(await calls(page)).toEqual([]);

  await bringModule(page, 'training');
  await expect(slotOf(page, 'training').locator('.title')).toBeVisible();
  expect(house.training.hits).toEqual([]);

  asked.length = 0;
  await bringModule(page, 'climate');
  await expect(slotOf(page, 'climate').locator('.degrees')).toBeVisible();
  expect(asked).toEqual(['climate/units']);
  await bringModule(page, 'vacuum');
  await expect(slotOf(page, 'vacuum').locator('.says')).toBeVisible();
  expect((await calls(page)).map(([name]) => name)).toEqual(['list', 'info', 'state']);
  asked.length = 0;
  await bringModule(page, 'shopping');
  await expect(slotOf(page, 'shopping').locator('.title')).toBeVisible();
  expect(new Set(asked)).toEqual(new Set(['shopping/changes']));

  // The cards that left stay drawn and ask nothing, not even when the app comes back or the network does.
  await bringModule(page, 'videos');
  await settle(page);
  asked.length = 0;
  const robot = (await calls(page)).length;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await context.setOffline(true);
  await context.setOffline(false);
  await settle(page);
  expect(asked).toEqual([]);
  expect(await calls(page)).toHaveLength(robot);
  await expect(page.locator('[data-card="climate"] .degrees')).toBeAttached();

  // Back in front, the card reads again.
  await bringModule(page, 'climate');
  await expect.poll(() => asked).toEqual(['climate/units']);
});

test('"Voltar à Base" takes one line on a phone', async ({ context, page }) => {
  await setUpHouse(context, page, {
    units: [{ id: 'n1', family: 'tuya', name: 'Smart 700' }],
    state: { cleaning: true, state: 'cleaning', battery: 64 },
  });
  await page.setViewportSize({ width: 390, height: 790 });
  await openCard(page, 'vacuum');
  const words = key(page, 'Voltar à Base').locator('span');
  const lines = () =>
    words.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getClientRects().length;
    });
  expect(await lines()).toBe(1);
  // Read in one go: the card may still be coming to the front.
  const inside = await words.evaluate((node) => {
    const [text, button] = [node, node.closest('button')!].map((part) =>
      part.getBoundingClientRect(),
    );
    return text.left > button.left && text.right < button.right;
  });
  expect(inside).toBe(true);
});

test('nothing moves when the content of a card comes', async ({ context, page }) => {
  const house = await setUpHouse(context, page);
  seedItems(house.shopping);
  await page.addInitScript(() => {
    const shifts: number[] = [];
    Object.assign(window, { shifts });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries())
        shifts.push((entry as PerformanceEntry & { value: number }).value);
    }).observe({ type: 'layout-shift', buffered: true });
  });
  await openHome(page);
  await expect(barIcon(page, 'vacuum')).toBeVisible();
  await settle(page);
  // Only the cards count here: what the home does before them was there already.
  await page.evaluate(() => ((window as unknown as { shifts: number[] }).shifts.length = 0));
  for (const module of MODULES) {
    await bringModule(page, module);
    await expect(slotOf(page, module).locator('p').first()).toBeAttached();
    await settle(page);
  }
  const shifts = await page.evaluate(() => (window as unknown as { shifts: number[] }).shifts);
  const total = shifts.reduce((sum, value) => sum + value, 0);
  test.info().annotations.push({ type: 'layout shift', description: String(total) });
  expect(total).toBeLessThan(0.01);
});

test('starts the workout of today from the home, and comes back to it', async ({
  context,
  page,
}) => {
  const { training } = await setUpHouse(context, page);
  seedProgram(training);
  await visitTraining(page);
  await openCard(page, 'training');
  await key(page, 'Começar').click();
  await expect(page).toHaveURL(/\/treino\/sessao$/);
  await expect(page.locator('app-workout-day .routine-name')).toContainText('Peito e Tríceps');
  // The module sends what the card wrote, in the same queue.
  await expect.poll(() => training.rows('sessions').length).toBe(1);

  await openCard(page, 'training');
  await key(page, 'Continuar').click();
  await expect(page).toHaveURL(/\/treino\/sessao$/);
  expect(training.rows('sessions')).toHaveLength(1);
});

test('ticks an item off and adds another, with the keyboard, and the module has the same list', async ({
  context,
  page,
}) => {
  const { shopping } = await setUpHouse(context, page);
  seedItems(shopping);
  await openCard(page, 'shopping');
  await key(page, 'Já Tenho: Banana').focus();
  await page.keyboard.press('Enter');
  await expect(slotOf(page, 'shopping').locator('.count')).toHaveText('5 para comprar');
  await expect(key(page, 'Já Tenho: Pão Francês 2')).toBeFocused();
  const field = slotOf(page, 'shopping').getByRole('textbox', { name: 'Adicionar à lista' });
  await field.fill('3 ovos');
  // The arrows move in the text, and do not change the card.
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('article.card.current')).toHaveAttribute('data-module', 'shopping');
  await page.keyboard.press('Enter');
  await expect(slotOf(page, 'shopping').locator('.count')).toHaveText('6 para comprar');
  await expect(field).toHaveValue('');
  const needed = () =>
    shopping.rows('listItem').filter(({ payload }) => payload['needed'] === true).length;
  await expect.poll(needed).toBe(6);
  await expect.poll(() => shopping.rows('product').length).toBe(7);

  await page.getByRole('link', { name: 'Abrir Compras' }).click();
  await expect(page.getByText('6 para comprar')).toBeVisible();
});

test('keeps what is ticked off without a network, and sends it when it is back', async ({
  context,
  page,
}) => {
  const { shopping } = await setUpHouse(context, page);
  seedItems(shopping);
  await openCard(page, 'shopping');
  await expect(slotOf(page, 'shopping').locator('.count')).toHaveText('6 para comprar');
  await context.setOffline(true);
  await key(page, 'Já Tenho: Banana').click();
  await expect(slotOf(page, 'shopping').locator('.count')).toHaveText('5 para comprar · Sem sinal');
  expect(shopping.batches).toEqual([]);
  await context.setOffline(false);
  await expect.poll(() => shopping.batches).toEqual([['listItem:l0']]);
  await expect(slotOf(page, 'shopping').locator('.count')).toHaveText('5 para comprar');
});

test('changes the degrees in one command and never has two on their way', async ({
  context,
  page,
}) => {
  const { climate } = await setUpHouse(context, page);
  await openCard(page, 'climate');
  const commands = () => climate.requests.filter(({ method }) => method === 'POST');
  // Two taps in one go: a busy WebKit takes longer between two clicks than the card waits to send.
  await key(page, 'Mais um grau').evaluate((button: HTMLElement) => {
    button.click();
    button.click();
  });
  await expect(slotOf(page, 'climate').locator('.degrees')).toHaveText('24°');
  await expect
    .poll(commands)
    .toEqual([{ method: 'POST', path: 'units/u-1/state', body: { target: 24 } }]);
  await expect(slotOf(page, 'climate').locator('.says')).toHaveText('Frio · Ambiente 27°');

  let answer!: () => void;
  const held = new Promise<void>((resolve) => (answer = resolve));
  let sent = 0;
  await context.route('**/climate/units/u-1/state', async (route) => {
    sent++;
    await held;
    await route.fallback();
  });
  await key(page, 'Desligar Sala').click();
  await expect(slotOf(page, 'climate').locator('.says')).toHaveText('Enviando');
  await key(page, 'Ligar Sala').click({ force: true });
  answer();
  await expect(slotOf(page, 'climate').locator('.says')).toHaveText('Desligado · Ambiente 27°');
  expect(sent).toBe(1);
  await expect(key(page, 'Mais um grau')).toHaveCount(0);
});

test('pauses the robot and sends it to its base', async ({ context, page }) => {
  await setUpHouse(context, page, {
    units: [{ id: 'n1', family: 'tuya', name: 'Smart 700' }],
    state: { cleaning: true, state: 'cleaning', battery: 64 },
  });
  await openCard(page, 'vacuum');
  await key(page, 'Pausar').click();
  await expect(slotOf(page, 'vacuum').locator('.says')).toHaveText('Em Pausa · Bateria 64%');
  await key(page, 'Voltar à Base').click();
  await expect(slotOf(page, 'vacuum').locator('.says')).toHaveText('Voltando à Base · Bateria 64%');
  // It is on its way: the key that would do nothing is gone.
  await expect(key(page, 'Voltar à Base')).toHaveCount(0);
  const commands = (await calls(page)).filter(([name]) => name === 'command');
  expect(commands.map(([, options]) => options)).toEqual([
    { id: 'n1', control: 'cleaning', value: false },
    { id: 'n1', control: 'dock' },
  ]);
});

test('a guest has only the cards of what was given', async ({ context, page }) => {
  const { identity } = await setUpHouse(context, page);
  identity.guests.push({
    id: '00000000-0000-4000-8000-00000000cafe',
    displayName: 'Convidado',
    email: 'convidado@example.com',
    password: 'senha-do-convidado-1',
    createdAt: '2026-10-20T12:00:00Z',
    permissions: ['module:tv', 'module:shopping'],
  });
  identity.role = 'guest';
  await page.goto('/');
  await expect(barIcon(page, 'shopping')).toBeVisible();
  for (const module of ['training', 'climate'])
    await expect(page.locator(`[data-card="${module}"]`)).toHaveCount(0);
  await bringModule(page, 'shopping');
  await expect(slotOf(page, 'shopping').getByRole('textbox')).toBeVisible();
});

test('the modules with nothing to show, and the planned ones, have no place for controls', async ({
  context,
  page,
}) => {
  const { identity } = await setUpHouse(context, page);
  identity.soonModules = ['health'];
  await openHome(page);
  await expect(barIcon(page, 'health')).toBeVisible();
  const withRoom = await page
    .locator('article.card:has(.controls)')
    .evaluateAll((cards) => cards.map((card) => card.getAttribute('data-module')).sort());
  expect(withRoom).toEqual([...MODULES, 'tv'].sort());
});

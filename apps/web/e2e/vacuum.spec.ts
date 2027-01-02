import type { Page } from '@playwright/test';
import { mockIdentityApi } from './auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from './fixtures';
import { expectNoA11yViolations, settle, smallTargets } from './screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from './tv/tv-mock';
import {
  CLEANING,
  OTHER,
  ROOM,
  calls,
  failWith,
  installFakeVacuum,
  mockVacuumApi,
  robotControls,
} from './vacuum-mock';
import { openModule } from './home/open-module';

// The API is mocked by Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

const SECRET = 'segredo-sintetico-do-projeto';
const title = (page: Page) => page.getByRole('heading', { level: 1 });
const key = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const commands = async (page: Page) =>
  (await calls(page)).filter(([method]) => method === 'command').map(([, options]) => options);

async function uncovered(page: Page) {
  await expect(page.locator('app-update-skeleton .ui-skeleton')).toHaveCount(0);
  await settle(page);
}

async function open(page: Page) {
  await page.goto('/aspirador');
  await expect(title(page)).toHaveText('Smart 700');
  await expect(page.locator('.state')).toBeVisible();
  await uncovered(page);
}

const connectRow = (page: Page) => page.getByRole('link', { name: 'Conectar Aspirador' });

/** Counts in the page every card of the vacuum that appears, even one that leaves at once. */
const countCards = (page: Page) =>
  page.addInitScript(() => {
    const counted = Object.assign(window, { vacuumCards: 0 });
    new MutationObserver(() => {
      if (document.querySelector('article[data-module="vacuum"]')) counted.vacuumCards += 1;
    }).observe(document, { childList: true, subtree: true });
  });

/** Where each piece is: top and bottom, in pixels of the page. */
const edges = (page: Page, selectors: readonly string[]) =>
  page.evaluate(
    (all) =>
      all.map((selector) => {
        const { top, bottom } = document.querySelector(selector)!.getBoundingClientRect();
        return [Math.round(top), Math.round(bottom)];
      }),
    selectors,
  );

test('without the app there is no card and the address goes to Início', async ({ page }) => {
  await page.goto('/aspirador');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('article[data-module="tv"]')).toBeVisible();
  await expect(page.locator('article[data-module="vacuum"]')).toHaveCount(0);
});

test('the card of Início draws the robot of the page', async ({ context, page }) => {
  await installFakeVacuum(context, { units: [ROOM], fails: { state: 'unreachable' } });
  await page.goto('/');
  const card = page.locator('article[data-module="vacuum"] path.line');
  const drawing = (await card.getAttribute('d'))!;
  await openModule(page, 'vacuum');
  const robot = page.locator('app-vacuum-icon path');
  expect(await robot.getAttribute('d')).toContain(drawing);
});

test('from the row of Configurações to a robot that cleans', async ({ context, page }) => {
  await installFakeVacuum(context);
  await mockVacuumApi(context, { robots: [] });
  await page.goto('/');
  await expect(page.locator('article[data-module="tv"]')).toBeVisible();
  await page.goto('/ajustes');
  await connectRow(page).click();
  await expect(page).toHaveURL(/\/aspirador$/);
  await key(page, 'Procurar Robô').click();
  await expect(page.getByText('Ainda não funciona com este modelo')).toBeVisible();
  await page.getByRole('button', { name: 'Smart 700' }).click();
  await key(page, 'Continuar').click();
  await key(page, 'Continuar').click();
  await page.getByLabel('Access ID').fill('projeto-1');
  const secret = page.getByLabel('Access Secret');
  await expect(secret).toHaveAttribute('type', 'password');
  await failWith(page, 'connectByProject', 'wrong_region');
  await secret.fill(SECRET);
  await key(page, 'Conectar').click();
  await expect(page.getByRole('alert')).toBeFocused();
  await expect(secret).toHaveValue('');

  await failWith(page, 'connectByProject', null);
  await page.getByRole('button', { name: /^Região/ }).click();
  await page.getByRole('button', { name: 'Europa (central)' }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await secret.fill(SECRET);
  await expect(key(page, 'Conectar')).toBeEnabled();
  await secret.press('Enter');
  await expect(title(page)).toHaveText('Smart 700');
  const kept = await page.evaluate(() =>
    JSON.stringify([
      { ...localStorage },
      { ...sessionStorage },
      location.href,
      history.state,
      document.documentElement.outerHTML,
    ]),
  );
  expect(kept).not.toContain(SECRET);

  await key(page, 'Limpar').click();
  await expect(page.locator('.state')).toHaveText('Limpando');
  await expect(page.getByText('Confirmado pelo robô')).toBeVisible();
  await key(page, 'Voltar à Base').click();
  await expect(page.locator('.state')).toHaveText('Voltando à Base');
  expect(await commands(page)).toEqual([
    { id: 'n1', control: 'cleaning', value: true },
    { id: 'n1', control: 'dock' },
  ]);

  await page.getByRole('link', { name: 'Voltar ao Início' }).click();
  await expect(page.locator('article[data-module="vacuum"]')).toBeVisible();
});

for (const [width, height] of [
  [360, 640],
  [768, 1024],
  [1280, 800],
] as const) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`without a robot only Configurações has it, ${width} ${colorScheme}`, async ({
      context,
      page,
    }) => {
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height });
      await installFakeVacuum(context);
      await mockVacuumApi(context, { robots: [] });
      await countCards(page);
      await page.goto('/');
      await expect(page.locator('article[data-module="tv"]')).toBeVisible();
      await settle(page);
      expect(await page.evaluate(() => (window as { vacuumCards?: number }).vacuumCards)).toBe(0);
      await page.goto('/ajustes');
      await expect(connectRow(page)).toBeVisible();
      await settle(page);
      await expectNoHorizontalScroll(page);
      await expectNoA11yViolations(page);
      await connectRow(page).scrollIntoViewIfNeeded();
      await screenshot(page, `test-results/vacuum-row-${width}-${colorScheme}.png`);
    });
  }
}

test('with a robot Configurações does not offer to connect one', async ({ context, page }) => {
  await installFakeVacuum(context, { units: [ROOM] });
  await mockVacuumApi(context, { robots: [] });
  await page.goto('/ajustes');
  await expect(page.getByRole('link', { name: 'Dispositivos' })).toBeVisible();
  await settle(page);
  await expect(connectRow(page)).toHaveCount(0);
});

for (const [width, height] of [
  [390, 664],
  [360, 640],
] as const) {
  test(`the state, the battery and the keys fit in ${width} x ${height}`, async ({
    context,
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await installFakeVacuum(context, { units: [ROOM], state: CLEANING });
    await open(page);
    const pieces = ['.head', '.ring', '.keys', '.air'];
    const before = await edges(page, pieces);
    expect(before.at(-1)![1]).toBeLessThanOrEqual(height);
    expect(
      await page.evaluate(() => {
        const root = document.scrollingElement!;
        return [root.scrollHeight - root.clientHeight, root.scrollWidth - root.clientWidth];
      }),
    ).toEqual([0, 0]);
    expect(await smallTargets(page)).toEqual([]);

    // A notice has its own place: nothing moves and no piece is over another one.
    await failWith(page, 'command', 'uncertain');
    await key(page, 'Pausar').click();
    await expect(page.getByRole('alert')).toHaveText('O robô não confirmou o pedido.');
    await settle(page);
    expect(await edges(page, pieces)).toEqual(before);
    const boxes = await edges(page, ['.head', '.notice', '.ring', '.keys', '.air']);
    for (let at = 1; at < boxes.length; at++)
      expect(boxes[at][0]).toBeGreaterThanOrEqual(boxes[at - 1][1]);
    expect(await smallTargets(page)).toEqual([]);
    expect(await commands(page)).toHaveLength(1);
    await key(page, 'Ler de Novo').click();
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(await commands(page)).toHaveLength(1);
  });
}

// The fonts of a system decide where a sentence breaks: the narrow text stands for the widest of them.
for (const [width, height] of [
  [390, 664],
  [360, 640],
] as const) {
  test(`a notice of three lines moves nothing in ${width} x ${height}`, async ({
    context,
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await installFakeVacuum(context, { units: [ROOM], state: CLEANING });
    await open(page);
    const pieces = ['.head', '.ring', '.keys', '.air'];
    const before = await edges(page, pieces);

    await failWith(page, 'command', 'uncertain');
    await key(page, 'Pausar').click();
    const alert = page.getByRole('alert');
    await expect(alert).toBeVisible();
    // Through the object model: the policy of the page refuses a style sheet of the test.
    const lines = await alert.evaluate((text) => {
      Object.assign(text.style, { flex: 'none', width: '7.5em' });
      return Math.round(text.clientHeight / parseFloat(getComputedStyle(text).lineHeight));
    });
    await settle(page);
    expect(lines).toBe(3);
    expect(await edges(page, pieces)).toEqual(before);
  });
}

test('a screen too low scrolls, and a lying one has two columns', async ({ context, page }) => {
  await installFakeVacuum(context, { units: [ROOM] });
  await page.setViewportSize({ width: 360, height: 440 });
  await open(page);
  const [ring, keys] = await edges(page, ['.ring', '.keys']);
  expect(keys[0]).toBeGreaterThanOrEqual(ring[1]);
  await page.setViewportSize({ width: 844, height: 390 });
  await settle(page);
  const left = await page.locator('.ring').boundingBox();
  const right = await page.locator('.keys').boundingBox();
  expect(right!.x).toBeGreaterThanOrEqual(left!.x + left!.width);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
});

test('the header sits where the TV has it', async ({ context, page }) => {
  await installFakeVacuum(context, { units: [ROOM] });
  const places = () =>
    page.evaluate(() =>
      ['.head', '.back', '.lead .bare'].map((selector) => {
        const { left, top, width, height } = document
          .querySelector(selector)!
          .getBoundingClientRect();
        return [left, top, width, height].map(Math.round);
      }),
    );
  await page.goto('/tv');
  await expect(page.locator('app-directional-ring')).toBeVisible();
  await uncovered(page);
  const tv = await places();
  await open(page);
  expect(await places()).toEqual(tv);
});

test('the keyboard does everything, in the order of the screen', async ({ context, page }) => {
  await installFakeVacuum(context, { units: [ROOM, OTHER] });
  await open(page);
  const names: string[] = [];
  for (let press = 0; press < 7; press++) {
    await page.keyboard.press('Tab');
    names.push(
      await page.evaluate(() => {
        const at = document.activeElement!;
        return at.getAttribute('aria-label') ?? at.textContent!.replace(/\s+/g, ' ').trim();
      }),
    );
  }
  expect(names).toEqual([
    'Voltar ao Início',
    'Mais opções',
    'Smart 700, trocar de robô',
    'Limpar',
    'Voltar à Base',
    'Sucção Média',
    'Água Pouca',
  ]);

  await page.getByRole('button', { name: 'Smart 700, trocar de robô' }).press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Escolher o robô' });
  await sheet.getByRole('button', { name: /Smart 900/ }).press('Enter');
  await expect(title(page)).toHaveText('Smart 900');
  await expect(page.getByRole('button', { name: 'Smart 900, trocar de robô' })).toBeFocused();
  await page.getByRole('button', { name: 'Mais opções' }).press('Enter');
  await page.getByRole('button', { name: 'Esquecer Este Robô' }).press('Enter');
  const question = page.getByRole('dialog', { name: 'Esquecer o robô?' });
  await expect(question).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(title(page)).toHaveText('Smart 900');
  expect((await calls(page)).filter(([method]) => method === 'forget')).toEqual([]);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every screen is readable, ${colorScheme}`, async ({ context, page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 640 });
    await installFakeVacuum(context, { state: { ...CLEANING, error: 'leftWheelUp' } });
    const check = async () => {
      await settle(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    };
    await page.goto('/aspirador');
    await expect(key(page, 'Procurar Robô')).toBeVisible();
    await uncovered(page);
    await check();
    await key(page, 'Procurar Robô').click();
    await expect(page.getByRole('heading', { name: 'Escolha o Robô' })).toBeFocused();
    await check();
    await page.getByRole('button', { name: 'Smart 700' }).click();
    await check();
    await key(page, 'Continuar').click();
    await check();
    await key(page, 'Continuar').click();
    await failWith(page, 'connectByProject', 'project_refused');
    await page.getByLabel('Access ID').fill('projeto-1');
    await page.getByLabel('Access Secret').fill(SECRET);
    await key(page, 'Conectar').click();
    await expect(page.getByRole('alert')).toBeVisible();
    await check();
    await page.getByRole('button', { name: /^Região/ }).click();
    await check();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await failWith(page, 'connectByProject', null);
    await page.getByLabel('Access Secret').fill(SECRET);
    await key(page, 'Conectar').click();
    await expect(page.locator('.state')).toHaveText('Limpando');
    await check();
    await page.getByRole('button', { name: 'Mais opções' }).click();
    await check();
    await page.getByRole('button', { name: 'Esquecer Este Robô' }).click();
    await expect(page.getByRole('dialog', { name: 'Esquecer o robô?' })).toBeVisible();
    await check();
  });
}

test('the search says how long it takes and can be left', async ({ context, page }) => {
  await installFakeVacuum(context, { found: null });
  await page.goto('/aspirador');
  await key(page, 'Procurar Robô').click();
  await expect(page.getByText('A busca leva 20 segundos.')).toBeVisible();
  await uncovered(page);
  await expectNoA11yViolations(page);
  await key(page, 'Cancelar').click();
  await expect(page.getByRole('heading', { name: 'Nenhum Robô Conectado' })).toBeVisible();
});

test('with reduced motion nothing moves, and the state is still clear', async ({
  context,
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await installFakeVacuum(context, { units: [ROOM], found: null });
  await open(page);
  const moving = () => page.evaluate(() => document.getAnimations().length);
  await key(page, 'Limpar').click();
  await expect(page.locator('.state')).toHaveText('Limpando');
  expect(await moving()).toBe(0);
  await page.getByRole('button', { name: 'Mais opções' }).click();
  await page.getByRole('button', { name: 'Conectar Outro Robô' }).click();
  await expect(page.getByRole('heading', { name: 'Procurando o Robô' })).toBeVisible();
  expect(await moving()).toBe(0);
});

test.describe('by a PC, in a browser', () => {
  /** What the browser asked of the robot, without the readings of the list. */
  const asked = (requests: readonly string[]) => requests.filter((one) => one !== 'GET');

  async function openByPc(page: Page) {
    await page.goto('/aspirador');
    await expect(title(page)).toHaveText('Robô da Sala');
    await expect(page.locator('.state')).toBeVisible();
    await uncovered(page);
  }

  test('commands from the card of Início, and offers nothing of the phone', async ({
    context,
    page,
  }) => {
    const pc = await mockVacuumApi(context);
    await page.goto('/');
    await openModule(page, 'vacuum');
    await expect(page.locator('.state')).toHaveText('Carregando');
    await key(page, 'Limpar').click();
    await expect(page.locator('.state')).toHaveText('Limpando');
    await expect(page.getByText('Confirmado pelo robô')).toBeVisible();
    expect(asked(pc.requests)).toEqual(['GET r1/state', 'POST r1/commands']);
    await page.getByRole('button', { name: 'Mais opções' }).click();
    const menu = page.getByRole('dialog', { name: 'Mais' });
    await expect(menu.getByRole('button', { name: 'Achar o Robô' })).toBeVisible();
    await expect(menu.getByText(/Conectar Outro Robô|Esquecer Este Robô/)).toHaveCount(0);
  });

  test('an account without a robot goes to Início', async ({ context, page }) => {
    await mockVacuumApi(context, { robots: [] });
    await page.goto('/aspirador');
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('article[data-module="tv"]')).toBeVisible();
    await expect(page.locator('article[data-module="vacuum"]')).toHaveCount(0);
  });

  test('a robot that leaves the account takes the page to Início', async ({ context, page }) => {
    const pc = await mockVacuumApi(context);
    await openByPc(page);
    pc.robots = [];
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page).toHaveURL(/\/$/);
  });

  test('a command without an answer is read again, and not sent again', async ({
    context,
    page,
  }) => {
    const pc = await mockVacuumApi(context, { uncertain: true });
    await openByPc(page);
    await key(page, 'Limpar').click();
    await expect(page.getByRole('alert')).toContainText('O robô não confirmou');
    pc.controls = robotControls(CLEANING);
    await key(page, 'Ler de Novo').click();
    await expect(page.locator('.state')).toHaveText('Limpando');
    await expect(page.getByRole('alert')).toHaveCount(0);
    expect(asked(pc.requests)).toEqual(['GET r1/state', 'POST r1/commands', 'GET r1/state']);
  });

  test('the keyboard goes back to the menu when the PC goes away', async ({ context, page }) => {
    const pc = await mockVacuumApi(context);
    await openByPc(page);
    await page.getByRole('button', { name: 'Mais opções' }).press('Enter');
    pc.refuse = 'agent_offline';
    await page.getByRole('button', { name: 'Achar o Robô' }).press('Enter');
    await expect(page.getByRole('alert')).toContainText('O PC está desligado.');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Mais opções' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog').getByRole('listitem')).toHaveText(['Usar pelo PC']);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    pc.refuse = null;
    await key(page, 'Tentar de Novo').press('Enter');
    await expect(page.locator('.state')).toHaveText('Carregando');
  });

  for (const colorScheme of ['light', 'dark'] as const)
    for (const [width, height] of [
      [360, 640],
      [768, 1024],
      [1280, 800],
    ] as const)
      test(`every state is readable, ${width} ${colorScheme}`, async ({ context, page }) => {
        await page.emulateMedia({ colorScheme });
        await page.setViewportSize({ width, height });
        const pc = await mockVacuumApi(context);
        await openByPc(page);
        for (const code of [null, 'agent_offline', 'no_pc', 'not_paired', 'forbidden']) {
          pc.refuse = code;
          await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
          await expect(page.locator('.empty')).toHaveCount(code ? 1 : 0);
          await settle(page);
          await expectNoHorizontalScroll(page);
          expect(await smallTargets(page)).toEqual([]);
          await expectNoA11yViolations(page);
        }
      });
});

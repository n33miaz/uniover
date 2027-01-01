import type { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from './auth/identity-mock';
import { ClimateMock, mockClimateApi } from './climate-mock';
import { expect, expectNoHorizontalScroll, test } from './fixtures';
import { expectNoA11yViolations, settle, smallTargets } from './screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from './tv/tv-mock';
import { openModule } from './home/open-module';

// The API is mocked by Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let climate: ClimateMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  climate = await mockClimateApi(context);
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

const dial = (page: Page) => page.getByRole('slider', { name: 'Temperatura' });
const name = (page: Page) => page.getByRole('heading', { level: 1 });
const commands = () => climate.requests.filter(({ method }) => method !== 'GET');
const readings = () => climate.requests.filter(({ method }) => method === 'GET').length;

/** The screen is there and the skeleton of the opening no longer covers it. */
async function uncovered(page: Page) {
  await expect(page.locator('app-update-skeleton .ui-skeleton')).toHaveCount(0);
  await settle(page);
}

async function open(page: Page) {
  await page.goto('/ar');
  await expect(name(page)).toHaveText('Sala');
  await uncovered(page);
}

test('from the card of the home to a changed degree and a schedule', async ({ page }) => {
  // A fixed afternoon: near midnight the shutdown falls on another day and its text gains the date.
  const now = new Date(2026, 10, 7, 15, 10, 0);
  await page.clock.install({ time: now });
  // The mock stamps its answers with the hour of the machine; this timer has to count from the hour of the page.
  await page.route('**/api/v1/climate/units/u-1/off-timer', (route) => {
    const request = route.request();
    const body = request.postDataJSON() as { minutes: number };
    climate.requests.push({ method: request.method(), path: 'units/u-1/off-timer', body });
    const [unit] = climate.units;
    const state = { ...unit.state, offInMinutes: body.minutes, readAt: now.toISOString() };
    climate.units[0] = { ...unit, state };
    return route.fulfill({ json: climate.units[0] });
  });

  await page.goto('/');
  await openModule(page, 'climate');
  await expect(page).toHaveURL(/\/ar$/);
  await expect(dial(page)).toHaveAttribute('aria-valuenow', '22');

  const more = page.getByRole('button', { name: 'Mais um grau' });
  await more.click();
  await more.click();
  await expect(dial(page)).toHaveAttribute('aria-valuenow', '24');
  await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
  expect(commands()).toEqual([{ method: 'POST', path: 'units/u-1/state', body: { target: 24 } }]);

  await page.getByRole('button', { name: 'Desligar Sala' }).click();
  const sheet = page.getByRole('dialog', { name: 'Desligar o ar?' });
  await sheet.getByRole('button', { name: 'Agendar Desligamento' }).click();
  await sheet.getByRole('button', { name: '30 min' }).click();
  await sheet.getByRole('button', { name: /^Agendar para/ }).click();
  await expect(sheet.getByText(/Desliga às \d\d:\d\d/)).toBeVisible();
  expect(commands().at(-1)).toEqual({
    method: 'PUT',
    path: 'units/u-1/off-timer',
    body: { minutes: 30 },
  });
  await page.keyboard.press('Escape');
  await expect(sheet).toBeHidden();
  await expect(page.locator('.power .scheduled')).toBeVisible();
  await expect(page.getByText(/Desliga em (29|30) min/)).toBeVisible();
});

/** To the TV and back, with no reload: the home opens again in the same start of the app. */
async function leaveAndReturn(page: Page) {
  const start = () => page.evaluate(() => performance.timeOrigin);
  const before = await start();
  await page.getByRole('link', { name: 'TV: Abrir controle' }).click();
  await expect(page).toHaveURL(/\/tv\/?$/);
  await page.getByRole('link', { name: 'Voltar ao Início' }).click();
  await expect(page).toHaveURL('/');
  await expect(page.locator('article[data-module="tv"]')).toBeVisible();
  await settle(page);
  expect(await start()).toBe(before);
}

test('with the module off there is no card, the address goes home, and each start asks once', async ({
  page,
}) => {
  climate.on = false;
  await page.goto('/');
  await expect(page.locator('article[data-module="tv"]')).toBeVisible();
  await expect.poll(readings).toBe(1);
  await leaveAndReturn(page);
  expect(readings()).toBe(1);

  await page.reload();
  await expect(page.locator('article[data-module="tv"]')).toBeVisible();
  await expect.poll(readings).toBe(2);
  await leaveAndReturn(page);
  await expect(page.locator('article[data-module="climate"]')).toHaveCount(0);
  expect(readings()).toBe(2);

  await page.goto('/ar');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('article[data-module="tv"]')).toBeVisible();
});

test('with the module on the day has one question, also after a reload', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('article[data-module="climate"]')).toBeVisible();
  await expect.poll(readings).toBe(1);
  await page.reload();
  await expect(page.locator('article[data-module="climate"]')).toBeVisible();
  await leaveAndReturn(page);
  expect(readings()).toBe(1);
});

test('the name opens the units, and one of them takes the page', async ({ page }) => {
  await open(page);
  await expect(page.locator('.winds button')).toHaveCount(4);
  await page.getByRole('button', { name: 'Sala, trocar de ar' }).click();
  const sheet = page.getByRole('dialog', { name: 'Escolher o ar' });
  await expect(sheet.locator('.ui-row')).toHaveText([/Sala\s*Frio\s*22°/, /Quarto\s*Seco\s*26°/]);
  await settle(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);

  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(sheet).toHaveCount(0);
  await expect(name(page)).toHaveText('Quarto');
  await expect(page.getByRole('button', { name: 'Quarto, trocar de ar' })).toBeFocused();
  await expect(dial(page)).toHaveAttribute('aria-valuemin', '18');
  await expect(page.locator('.number')).toHaveText('26°');
  await expect(page.locator('.modes button')).toHaveText(['Frio', 'Seco']);
  await expect(page.locator('.winds button')).toHaveText(['1', '3']);

  await page.getByRole('button', { name: 'Quarto, trocar de ar' }).click();
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(name(page)).toHaveText('Quarto');
});

/** Where the pieces both remotes have are, in pixels of the page. */
const places = (page: Page, selectors: readonly string[]) =>
  page.evaluate(
    (all) =>
      all.map((selector) => {
        const { left, top, width, height } = document
          .querySelector(selector)!
          .getBoundingClientRect();
        return [left, top, width, height].map((side) => Math.round(side));
      }),
    selectors,
  );

test('the header and the pill sit where the TV has them', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  const header = ['.head', '.back', 'h1', '.head app-status-dot', '.power', '.power app-tv-icon'];
  const keys = [
    '.pill',
    '.pill-btn:first-of-type app-tv-icon',
    '.pill-btn:last-of-type app-tv-icon',
  ];
  await page.goto('/tv');
  await expect(page.locator('app-directional-ring')).toBeVisible();
  await uncovered(page);
  const tvHeader = await places(page, header);
  const tvKeys = await places(page, keys);
  const [tvRing] = await places(page, ['.ring']);
  await open(page);
  const arHeader = await places(page, header);
  for (const at of [0, 1, 3, 4, 5]) expect(arHeader[at], header[at]).toEqual(tvHeader[at]);
  const middle = ([left, , width]: number[]) => left + width / 2;
  expect(Math.abs(middle(arHeader[2]) - middle(tvHeader[2]))).toBeLessThanOrEqual(1);
  expect(await places(page, keys)).toEqual(tvKeys);
  const [ring] = await places(page, ['.ring']);
  expect(middle(ring)).toBe(middle(tvRing));
  expect(ring[2]).toBeGreaterThanOrEqual(tvRing[2]);
  const height = ([, top, , size]: number[]) => top + size / 2;
  expect(Math.abs(height(ring) - height(tvRing))).toBeLessThanOrEqual(4);

  // An open sheet moves nothing under it.
  await page.getByRole('button', { name: 'Desligar Sala' }).click();
  await expect(page.getByRole('dialog', { name: 'Desligar o ar?' })).toBeVisible();
  expect(await places(page, keys)).toEqual(tvKeys);
});

for (const [width, height] of [
  [390, 664],
  [360, 640],
] as const) {
  test(`the whole control fits in ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    climate.units[0] = {
      ...climate.units[0],
      state: { ...climate.units[0].state, offInMinutes: 90 },
    };
    await open(page);
    const room = await page.evaluate(() => {
      const root = document.scrollingElement!;
      return [root.scrollHeight - root.clientHeight, root.scrollWidth - root.clientWidth];
    });
    expect(room).toEqual([0, 0]);
    expect(await smallTargets(page)).toEqual([]);
    // No piece is over another one, with a notice on the screen too.
    climate.failNext = { status: 502, kind: 'climate-maker-failed' };
    const before = await places(page, ['.ring', '.pill']);
    await page.getByRole('button', { name: 'Seco' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await settle(page);
    expect(await places(page, ['.ring', '.pill'])).toEqual(before);
    const boxes = await places(page, ['.head', '.notice', '.ring', '.bottom']);
    for (let at = 1; at < boxes.length; at++)
      expect(boxes[at][1]).toBeGreaterThanOrEqual(boxes[at - 1][1] + boxes[at - 1][3]);
  });
}

test('a screen too low scrolls, and a lying one has two columns', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 440 });
  await open(page);
  expect(
    await page.evaluate(() => {
      const root = document.scrollingElement!;
      return root.scrollHeight - root.clientHeight;
    }),
  ).toBeGreaterThan(0);
  await page.setViewportSize({ width: 844, height: 390 });
  await settle(page);
  const [ring, bottom] = await places(page, ['.ring', '.bottom']);
  expect(bottom[0]).toBeGreaterThanOrEqual(ring[0] + ring[2]);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
});

test('the keyboard reaches every key in the order of the screen', async ({ page }) => {
  await open(page);
  const names: string[] = [];
  for (let press = 0; press < 16; press++) {
    await page.keyboard.press('Tab');
    names.push(
      await page.evaluate(() => {
        const at = document.activeElement!;
        return at.getAttribute('aria-label') ?? at.textContent!.trim();
      }),
    );
  }
  expect(names).toEqual([
    'Voltar ao Início',
    'Mais opções',
    'Sala, trocar de ar',
    'Desligar Sala',
    'Temperatura',
    'Mais um grau',
    'Menos um grau',
    'Frio',
    'Quente',
    'Seco',
    'Vento',
    'Auto',
    'Vento Auto',
    'Vento 1',
    'Vento 2',
    'Vento 3',
  ]);
});

test('the finger turns the dial and the last degree is sent once', async ({ page }) => {
  await open(page);
  const ring = (await page.locator('.ring').boundingBox())!;
  const at = (degrees: number) => {
    const angle = (degrees * Math.PI) / 180;
    const radius = ring.width * 0.42;
    return [
      ring.x + ring.width / 2 + radius * Math.cos(angle),
      ring.y + ring.height / 2 + radius * Math.sin(angle),
    ] as const;
  };
  await page.mouse.move(...at(270));
  await page.mouse.down();
  await page.mouse.move(...at(315), { steps: 6 });
  await page.mouse.move(...at(405), { steps: 6 });
  await expect(dial(page)).toHaveAttribute('aria-valuenow', '30');
  expect(commands()).toEqual([]);
  await page.mouse.up();
  await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
  expect(commands().map(({ body }) => body)).toEqual([{ target: 30 }]);
});

test('the arrow keys turn the dial, and a failure puts it back with the reason', async ({
  page,
}) => {
  await open(page);
  climate.failNext = { status: 502, kind: 'climate-maker-failed' };
  await dial(page).focus();
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(dial(page)).toHaveAttribute('aria-valuenow', '24');
  await expect(page.getByRole('alert')).toHaveText('A marca do ar não respondeu. Tente de novo.');
  await expect(dial(page)).toHaveAttribute('aria-valuenow', '22');
});

test('a mode without temperature keeps only the number, and the next one brings the dial back', async ({
  page,
}) => {
  await open(page);
  const mode = (name: string) => page.locator('.modes').getByRole('button', { name });
  const keys = page.getByRole('button', { name: /^(Mais|Menos) um grau$/ });
  for (const name of ['Seco', 'Vento']) {
    // Degrees that still rest when the mode changes do not reach a mode without temperature.
    await page.getByRole('button', { name: 'Mais um grau' }).click();
    await mode(name).click();
    await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
    await expect(dial(page)).toHaveCount(0);
    await expect(keys).toHaveCount(0);
    await expect(page.locator('.knob')).toHaveCount(0);
    await expect(page.locator('.number')).toHaveText('22°');
    await expect(page.locator('.modes button')).toHaveCount(5);
    await expectNoA11yViolations(page);
    await mode('Frio').click();
    await expect(dial(page)).toHaveAttribute('aria-valuenow', '22');
    await expect(keys).toHaveCount(2);
  }
  expect(commands().map(({ body }) => body)).toEqual([
    { mode: 'dry' },
    { mode: 'cool' },
    { mode: 'fan' },
    { mode: 'cool' },
  ]);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every mode wears the accent and nothing is out of place, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await open(page);
    for (const mode of ['Quente', 'Seco', 'Auto', 'Vento', 'Frio']) {
      const choice = page.locator('.modes').getByRole('button', { name: mode });
      await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
      await settle(page);
      // The fill of the chosen key has the accent, whatever the mode is.
      const [fill, accent] = await choice.locator('.fill').evaluate((element) => {
        const probe = document.body.appendChild(document.createElement('i'));
        probe.style.color = 'var(--a-accent)';
        const colors = [getComputedStyle(element).backgroundColor, getComputedStyle(probe).color];
        probe.remove();
        return colors;
      });
      expect(fill).toBe(accent);
      await expectNoA11yViolations(page);
    }

    for (const viewport of [
      { width: 360, height: 640 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await settle(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    }
  });

  test(`the way to connect is readable, ${colorScheme}`, async ({ page }) => {
    climate.connection = 'none';
    climate.units = [];
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 640 });
    await page.goto('/ar');
    const token = page.getByLabel('Token');
    await expect(token).toHaveAttribute('type', 'password');
    await uncovered(page);
    await expectNoHorizontalScroll(page);
    await expectNoA11yViolations(page);

    await token.fill('synthetic-token');
    await page.getByRole('button', { name: 'Conectar' }).click();
    await expect(page.getByRole('heading', { name: 'Nenhum Ar Encontrado' })).toBeVisible();
    await settle(page);
    await expectNoA11yViolations(page);
    expect(commands()).toEqual([
      { method: 'PUT', path: 'connection', body: { token: 'synthetic-token', country: 'BR' } },
    ]);
    const kept = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    );
    expect(kept).not.toContain('synthetic-token');
  });
}

test('with reduced motion nothing moves, and the state is still clear', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page);
  const moving = () => page.evaluate(() => document.getAnimations().length);
  const choice = page.locator('.modes').getByRole('button', { name: 'Quente' });
  await page.getByRole('button', { name: 'Mais um grau' }).click();
  await expect(page.locator('.number')).toHaveText('23°');
  expect(await moving()).toBe(0);
  await choice.click();
  await expect(choice.locator('.fill')).toHaveCSS('opacity', '1');
  expect(await moving()).toBe(0);
});

test('the arc glides to the degrees and only transform and opacity move', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page);
  // Every transition the ring and the keys start, from now on.
  const moved = await page.locator('.remote').evaluateHandle((remote) => {
    const names = new Set<string>();
    remote.addEventListener('transitionrun', (event) =>
      names.add((event as TransitionEvent).propertyName),
    );
    return names;
  });
  const names = () => moved.evaluate((all) => [...all]);
  await page.getByRole('button', { name: 'Mais um grau' }).click();
  // `--turn` is the number that the transforms of the arc and of the knob read.
  await expect.poll(names).toContain('--turn');
  await page.locator('.modes').getByRole('button', { name: 'Quente' }).click();
  await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
  await settle(page);
  const allowed = ['--turn', 'opacity', 'transform', 'translate', 'scale', 'filter'];
  expect((await names()).filter((key) => !allowed.includes(key))).toEqual([]);
});

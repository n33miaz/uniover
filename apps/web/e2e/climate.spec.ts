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
  await sheet.getByRole('button', { name: '30 min' }).click();
  await expect(sheet.getByText(/Desliga hoje às\s15:\d\d/)).toBeVisible();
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

for (const colorScheme of ['light', 'dark'] as const)
  for (const width of [360, 768, 1280])
    test(`a time of one's own fits at ${width} px, ${colorScheme}`, async ({ page }) => {
      await page.clock.install({ time: new Date(2026, 10, 7, 20, 30, 0) });
      await page.emulateMedia({ colorScheme });
      await page.setViewportSize({ width, height: 800 });
      await open(page);
      await page.getByRole('button', { name: 'Desligar Sala' }).click();
      const sheet = page.getByRole('dialog', { name: 'Desligar o ar?' });
      await sheet.getByRole('button', { name: 'Daqui a X Horas' }).click();
      await expect(sheet.getByText(/Desliga hoje às\s23:3\d/)).toBeVisible();
      await expectNoA11yViolations(page);
      await sheet.getByRole('button', { name: 'Até Data e Hora' }).click();
      await sheet.getByLabel('Dia', { exact: true }).fill('2026-11-08');
      await sheet.getByLabel('Hora', { exact: true }).fill('00:00');
      await expect(sheet.getByText('Desliga à meia-noite de hoje para amanhã')).toBeVisible();
      await sheet.getByLabel('Dia', { exact: true }).fill('2026-11-07');
      await expect(sheet.getByText('Essa hora já passou. Escolha outra.')).toBeVisible();
      await expect(sheet.getByRole('button', { name: 'Agendar', exact: true })).toBeDisabled();
      await expectNoA11yViolations(page);
      expect(await sheet.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      expect(await toSide(page)).toBe(0);
    });

/** How far the page scrolls to the side. */
const toSide = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - innerWidth);

/**
 * Stops the time of the page, so that the rest of the degrees and the frames only pass with `runFor`, however slow the
 * machine is. It needs `page.clock.install()` before the screen opens.
 */
async function holdTime(page: Page) {
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 5000);
}

/** To the TV and back, with no reload: the home opens again in the same start of the app. */
async function leaveAndReturn(page: Page) {
  const start = () => page.evaluate(() => performance.timeOrigin);
  const before = await start();
  await openModule(page, 'tv');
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

/** What the eye compares in a header: the place, the letter and the colours of each piece, in the order of the page. */
const looks = (page: Page) =>
  page.evaluate(() => {
    const pieces =
      '.back, .circle.bare, .head app-status-dot, .power, .head app-tv-icon:not(.chevron)';
    const head = document.querySelector('.head')!;
    return [head, ...head.querySelectorAll(pieces)].map((piece) => {
      const { left, top, width, height } = piece.getBoundingClientRect();
      const { backgroundColor, borderColor, borderRadius } = getComputedStyle(piece);
      const key = piece.matches('.circle');
      const color = piece.matches('.power') ? getComputedStyle(piece).color : '';
      const box = [left, top, width, height].map(Math.round).join(' ');
      return [
        piece.classList[0] ?? piece.localName,
        box,
        color,
        backgroundColor,
        key && borderColor,
        borderRadius,
      ];
    });
  });

for (const [width, height] of [
  [360, 640],
  [412, 800],
] as const)
  test(`the header has the measures of the TV header, ${width}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const title = () =>
      page.locator('.head .title-text').evaluate((text) => {
        const { top, left, width, height } = text.getBoundingClientRect();
        const { fontSize, fontWeight, color } = getComputedStyle(text);
        // The letters differ; the line they stand on, its middle and its type do not.
        return [Math.round(top), height, Math.round(left + width / 2), fontSize, fontWeight, color];
      });
    await page.goto('/tv');
    await expect(page.locator('app-directional-ring')).toBeVisible();
    await uncovered(page);
    const [tv, tvTitle] = [await looks(page), await title()];
    await open(page);
    expect(await looks(page)).toEqual(tv);
    expect(await title()).toEqual(tvTitle);

    // Off, the key that turns it on is green, as in the TV.
    climate.units[0] = { ...climate.units[0], state: { ...climate.units[0].state, power: false } };
    await open(page);
    const [power, green] = await page.locator('.head .power').evaluate((key) => {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.color = 'var(--a-accent)';
      const colors = [getComputedStyle(key).color, getComputedStyle(probe).color];
      probe.remove();
      return colors;
    });
    expect(power).toBe(green);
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
  await page.clock.install();
  await open(page);
  const mode = (name: string) => page.locator('.modes').getByRole('button', { name });
  const keys = page.getByRole('button', { name: /^(Mais|Menos) um grau$/ });
  for (const name of ['Seco', 'Vento']) {
    // Degrees that still rest when the mode changes do not reach a mode without temperature.
    await holdTime(page);
    await page.getByRole('button', { name: 'Mais um grau' }).click();
    await mode(name).click();
    await page.clock.resume();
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
    const ring = new Set<string>();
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
      const arc = page.locator('.arc').first();
      ring.add(await arc.evaluate((element) => getComputedStyle(element).stroke));
      await expectNoA11yViolations(page);
    }
    // The ring has a colour for each of them.
    expect(ring.size).toBe(5);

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
    // Six steps, each at three sizes.
    test.slow();
    climate.connection = 'none';
    // The drawings never stop by themselves: with reduced motion each one shows its end.
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await page.goto('/ar');
    const title = (name: string) => page.getByRole('heading', { level: 2, name });
    await expect(title('Qual É a Marca?')).toBeVisible();
    await uncovered(page);
    const check = async () => {
      for (const [width, height] of [
        [360, 640],
        [768, 1024],
        [1280, 800],
      ]) {
        await page.setViewportSize({ width, height });
        await settle(page);
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
        const lines = await page
          .locator('.step-title')
          .evaluate((node) => node.clientHeight / parseFloat(getComputedStyle(node).lineHeight));
        expect(lines).toBeLessThan(1.5);
      }
    };
    await check();
    for (const [button, next] of [
      ['LG', 'Deixe o Ar no App da LG'],
      ['Continuar', 'Entre no Site da LG'],
      ['Já Entrei', 'Crie um Token'],
      ['Continuar', 'Cole o Token'],
    ]) {
      await page.getByRole('button', { name: button, exact: true }).click();
      await expect(title(next)).toBeFocused();
      await check();
    }

    const token = page.getByLabel('Token', { exact: true });
    await expect(token).toHaveAttribute('type', 'password');
    await token.fill('synthetic-token');
    await page.getByRole('button', { name: 'Conectar' }).click();
    await expect(title('Ar Conectado')).toBeFocused();
    await check();
    expect(commands()).toEqual([
      { method: 'PUT', path: 'connection', body: { token: 'synthetic-token' } },
    ]);
    const kept = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }, location.href]),
    );
    expect(kept).not.toContain('synthetic-token');
    await page.getByRole('button', { name: 'Abrir o Controle' }).click();
    await expect(dial(page)).toBeVisible();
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

/** Everything that starts to move in the page from now on, and where the arc and the number are in each frame. */
async function watchMoves(page: Page) {
  const seen = await page.evaluateHandle(() => {
    const starts: string[] = [];
    const turns: number[] = [];
    let glides = 0;
    const say = (event: Event) => {
      const node = event.target as Element;
      if (node.closest('app-climate-air')) return;
      const what =
        (event as TransitionEvent).propertyName ?? (event as AnimationEvent).animationName;
      starts.push(`${node.classList[0] ?? node.localName} ${what}`);
    };
    document.addEventListener('transitionrun', say, true);
    document.addEventListener('animationstart', say, true);
    const dial = document.querySelector<HTMLElement>('app-climate-dial')!;
    const number = dial.querySelector('.number')!;
    let was = false;
    new MutationObserver(() => {
      const is = number.classList.contains('gliding');
      if (is && !was) glides++;
      was = is;
    }).observe(number, { attributeFilter: ['class'] });
    const frame = () => {
      turns.push(Number(dial.style.getPropertyValue('--turn')));
      requestAnimationFrame(frame);
    };
    frame();
    return { read: () => ({ starts: [...new Set(starts)], turns: [...turns], glides }) };
  });
  return () => seen.evaluate((all) => all.read());
}
const onlyGrows = (turns: readonly number[]) =>
  turns.every((turn, at) => at === 0 || turn >= turns[at - 1]);
/** What still moves, besides the air behind the ring. */
const stillMoving = (page: Page) =>
  page.evaluate(() => [
    ...document
      .getAnimations()
      .filter(({ playState }) => playState === 'running')
      .filter(({ effect }) => !(effect as KeyframeEffect).target?.closest('app-climate-air'))
      .map(({ playState }) => playState),
    ...[...document.querySelectorAll('.gliding')].map(() => 'gliding'),
  ]);

test('one touch on plus starts one movement of the number and the arc, and the icon stays still', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.clock.install();
  await open(page);
  await holdTime(page);
  const read = await watchMoves(page);
  const more = page.getByRole('button', { name: 'Mais um grau' });
  await more.click();
  // The key lights and the browser takes that style before the time that puts it out passes.
  await page.clock.runFor(16);
  await more.evaluate((key) => getComputedStyle(key, '::before').opacity);
  // The whole glide and the rest of the degrees, with every frame of the way.
  await page.clock.runFor(1000);
  await page.clock.resume();
  await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
  await settle(page);
  const { starts, turns, glides } = await read();
  // The light of the key, and nothing else: no icon, no border, no second wave. The message under the readings only fades.
  const message = /^(said|line) \S*fade-(in|out)$/;
  expect(starts.filter((start) => !message.test(start))).toEqual(['pill-btn opacity']);
  expect(starts.some((start) => message.test(start))).toBe(true);
  expect(glides).toBe(1);
  expect(onlyGrows(turns)).toBe(true);
  expect(new Set(turns).size).toBeGreaterThan(4);
  expect(turns.at(-1)).toBeCloseTo(7 / 14, 5);
  expect(await stillMoving(page)).toEqual([]);
});

test('ten quick touches end at the right degree with no animation left running', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  climate.units[0] = { ...climate.units[0], state: { ...climate.units[0].state, target: 17 } };
  await page.clock.install();
  await open(page);
  await holdTime(page);
  const read = await watchMoves(page);
  const more = page.getByRole('button', { name: 'Mais um grau' });
  // A tenth of a second of the page between two touches, well inside the rest of the degrees.
  for (let touch = 0; touch < 10; touch++) {
    await more.click();
    await page.clock.runFor(100);
  }
  await page.clock.runFor(1000);
  await page.clock.resume();
  await expect(page.locator('.number')).toHaveText('27°');
  await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
  await settle(page);
  const { turns } = await read();
  expect(onlyGrows(turns)).toBe(true);
  expect(turns.at(-1)).toBeCloseTo(11 / 14, 5);
  expect(await stillMoving(page)).toEqual([]);
  expect(commands().map(({ body }) => body)).toEqual([{ target: 27 }]);
});

test('a held key keeps one glide going until it is let go', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  climate.units[0] = { ...climate.units[0], state: { ...climate.units[0].state, target: 17 } };
  await open(page);
  const read = await watchMoves(page);
  await page.getByRole('button', { name: 'Mais um grau' }).hover();
  await page.mouse.down();
  await page.waitForFunction(() => parseInt(document.querySelector('.number')!.textContent!) >= 22);
  await page.mouse.up();
  await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
  const { turns, glides } = await read();
  const chosen = parseInt((await page.locator('.number').textContent())!);
  expect(glides).toBe(1);
  expect(onlyGrows(turns)).toBe(true);
  expect(turns.at(-1)).toBeCloseTo((chosen - 16) / 14, 5);
  expect(commands().map(({ body }) => body)).toEqual([{ target: chosen }]);
});

test('particles stop when the unit is off, the page is hidden, a sheet is open or motion is reduced', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page);
  const grains = page.locator('app-climate-air i');
  const moving = () =>
    page.evaluate(
      () =>
        document
          .getAnimations()
          .filter(({ effect }) => (effect as KeyframeEffect).target?.closest('app-climate-air'))
          .length,
    );
  const runs = async () => {
    await expect.poll(moving).toBeGreaterThan(0);
    expect(await grains.count()).toBeLessThanOrEqual(24);
  };
  const stops = async () => {
    await expect(grains).toHaveCount(0);
    await expect.poll(moving).toBe(0);
  };
  await runs();
  // They are under the degrees and take no touch.
  expect(
    await page.locator('.number').evaluate((number) => {
      const air = document.querySelector('app-climate-air')!;
      const after = air.compareDocumentPosition(number) & Node.DOCUMENT_POSITION_FOLLOWING;
      return [after > 0, getComputedStyle(air).pointerEvents];
    }),
  ).toEqual([true, 'none']);

  await page.getByRole('button', { name: 'Sala, trocar de ar' }).click();
  await stops();
  await page.keyboard.press('Escape');
  await runs();

  const visible = (state: string) =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', { value, configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  await visible('hidden');
  await stops();
  await visible('visible');
  await runs();

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await stops();
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await runs();

  await page.getByRole('button', { name: 'Desligar Sala' }).click();
  await page.getByRole('button', { name: 'Desligar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ligar Sala' })).toBeVisible();
  await stops();
});

test('a change of mode moves only what the screen composes, and then all is still', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page);
  const read = await watchMoves(page);
  await page.locator('.modes').getByRole('button', { name: 'Quente' }).click();
  await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
  await settle(page);
  const allowed = /(opacity|transform|translate|scale|filter|fx-pop|fade-in|fade-out)$/;
  // And the colour of the ring, which is one value.
  const painted = async () => (await read()).starts.filter((start) => !allowed.test(start));
  expect(await painted()).toEqual(['ring --mood']);
  expect(await stillMoving(page)).toEqual([]);

  // To sleep, its light leaves with the colour.
  await page.getByRole('button', { name: 'Desligar Sala' }).click();
  await page.getByRole('button', { name: 'Desligar', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ligar Sala' })).toBeVisible();
  await settle(page);
  const lit = page
    .locator('.ring')
    .evaluate((ring) => getComputedStyle(ring).getPropertyValue('--lit'));
  expect(await lit).toBe('0');
  expect(await painted()).toContain('ring --lit');
  expect(await stillMoving(page)).toEqual([]);
});

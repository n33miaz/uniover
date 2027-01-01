import type { Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { startFamily } from './family-checks';
import {
  LONG_NAME,
  NOON,
  OTHER_LINK,
  PAUSED,
  barHeights,
  controls,
  fillFamily,
  groupBoxes,
  motionSeen,
  recordMotion,
} from './look-checks';
import { DAUGHTER, type FamilyMock, LINK, VISIT, everyTv, person } from './family-mock';
import { mockUse } from './use-mock';

// Playwright does not intercept what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let family: FamilyMock;

test.beforeEach(async ({ context, page }) => {
  family = await startFamily(context, page);
  await page.clock.setFixedTime(NOON);
  fillFamily(family);
  const use = await mockUse(context, NOON);
  Object.assign(use, { usage: 'ok', activity: 'ok' });
});

const heading = (page: Page, name: string) => page.getByRole('heading', { name, exact: true });
const group = (page: Page, name: string) =>
  page.locator('section').filter({ has: heading(page, name) });
const top = (page: Page, selector: string) =>
  page
    .locator(selector)
    .first()
    .evaluate((element) => element.getBoundingClientRect().top + scrollY);
/** Comes from another screen of the app: the page has the movement of who navigates, not the still one of the boot. */
async function enter(page: Page) {
  await page.goto('/ajustes');
  await settle(page);
  await page.getByRole('link', { name: /^Família/ }).click();
  await expect(page).toHaveURL(/\/familia$/);
}

test.describe('every control of before is still there', () => {
  // By role and accessible name. "Mudar" is now the whole row "A Família Usa".
  test('in Família', async ({ page }) => {
    await page.goto('/familia');
    await expect(heading(page, 'De antes')).toBeVisible();
    await expect(heading(page, 'Links esperando')).toBeVisible();
    const found = await controls(page);
    expect(found).toEqual([
      'link Convidar',
      'link Filha',
      'link Sobrinho Pausado',
      'link Visita',
      'button + 1 dia',
      'button Remover',
      'link A Família Usa: TVs, Ar e Compras',
      'button Cancelar',
      'button Cancelar',
      'button Sair',
      'button Sair',
    ]);
  });

  const SWITCHES = [
    'switch Todas as TVs',
    'button Escolher TVs',
    'switch Todos os PCs',
    'button Escolher PCs',
    'switch Ar da Sala E o que vier depois',
    'switch Lista de compras',
  ];
  const WHO = ['radio Família', 'radio Convidado'];

  test('in Convidar', async ({ page }) => {
    await page.goto('/familia/convidar');
    await expect(page.getByRole('button', { name: 'Criar Link' })).toBeVisible();
    expect(await controls(page)).toEqual([
      ...WHO,
      ...SWITCHES,
      'combobox Até quando',
      'button Criar Link',
    ]);
  });

  test('in A Família Usa', async ({ page }) => {
    await page.goto('/familia/mudar');
    await page.getByRole('switch', { name: 'Lista de compras' }).click();
    await expect(page.getByRole('button', { name: 'Salvar' })).toBeVisible();
    expect(await controls(page)).toEqual([...SWITCHES, 'button Salvar']);
  });

  test('in a person', async ({ page }) => {
    await page.goto(`/familia/pessoa/${DAUGHTER}`);
    await page.getByRole('switch', { name: 'Lista de compras' }).click();
    await expect(page.getByRole('button', { name: 'Ver Mais' })).toBeVisible();
    await expect(page.getByRole('radio', { name: /^Hoje/ })).toBeVisible();
    expect(await controls(page)).toEqual([
      'radio Quarta, 14/10: 1 h 20 min',
      'radio Quinta, 15/10: 2 h 40 min',
      'radio Sexta, 16/10: 1 h 45 min',
      'radio Sábado, 17/10: 0 min',
      'radio Domingo, 18/10: 2 h 55 min',
      'radio Segunda, 19/10: 40 min',
      'radio Hoje: 1 h 45 min',
      'button Ver Mais',
      ...WHO,
      ...SWITCHES,
      'button Voltar ao da Família',
      'combobox Até quando',
      'button Salvar',
      'button Pausar',
      'button Remover',
    ]);
  });
});

test('the groups of Família come in the order of use', async ({ page }) => {
  await page.goto('/familia');
  await expect(heading(page, 'Links esperando')).toBeVisible();
  await expect(heading(page, 'De antes')).toBeVisible();
  await settle(page);
  const order = await page
    .locator('a.primary, section h2, [href="/familia/mudar"]')
    .evaluateAll((parts) =>
      parts
        .map((part) => ({ name: part.textContent?.trim(), y: part.getBoundingClientRect().top }))
        .sort((a, b) => a.y - b.y)
        .map(({ name }) => name),
    );
  expect(order).toEqual([
    'Convidar',
    'Pessoas',
    'De antes',
    'A Família Usa',
    'Links esperando',
    'Você também está em',
  ]);
});

test.describe('a fold opens', () => {
  const rooms = (page: Page) => page.getByRole('switch', { name: 'TV da Sala' });

  test('by touch and by keyboard', async ({ page }) => {
    await page.goto('/familia/convidar');
    const choose = page.getByRole('button', { name: 'Escolher TVs' });
    await recordMotion(page);
    await choose.click();
    await expect(rooms(page)).toBeVisible();
    await settle(page);
    const moved = await motionSeen(page);
    expect(moved).toEqual(expect.arrayContaining(['grid-template-rows', 'rotate']));
    await choose.click();
    await expect(rooms(page)).toHaveCount(0);

    await choose.focus();
    await page.keyboard.press('Enter');
    await expect(rooms(page)).toBeVisible();
    await expect(choose).toBeFocused();
    await page.keyboard.press('Space');
    await expect(rooms(page)).toHaveCount(0);
    await expect(choose).toHaveAttribute('aria-expanded', 'false');
  });

  test('and tapped twice fast ends closed, without a jump', async ({ page }) => {
    await page.goto('/familia/convidar');
    const choose = page.getByRole('button', { name: 'Escolher TVs' });
    await expect(choose).toBeVisible();
    await settle(page);
    const before = await top(page, '#family-length');
    // The second tap comes in the middle of the opening; from there the height only goes back.
    const heights = await choose.evaluate(async (button: HTMLElement) => {
      const frame = () => new Promise(requestAnimationFrame);
      const height = () => document.querySelector('.fold')?.getBoundingClientRect().height ?? 0;
      button.click();
      const start = performance.now();
      while (performance.now() - start < 70) await frame();
      const half = height();
      button.click();
      const after: number[] = [];
      while (document.querySelector('.fold')) {
        await frame();
        after.push(height());
      }
      return { half, tallest: Math.max(...after) };
    });
    expect(heights.half).toBeGreaterThan(0);
    expect(heights.half).toBeLessThan(120);
    // One more frame of the opening may be drawn before the tap is answered.
    expect(heights.tallest).toBeLessThan(120);
    await expect(choose).toHaveAttribute('aria-expanded', 'false');
    await expect(rooms(page)).toHaveCount(0);
    expect(await top(page, '#family-length')).toBeCloseTo(before, 0);
  });
});

test('the groups come in one after the other at the first opening, not at each return', async ({
  page,
}) => {
  await enter(page);
  await expect(heading(page, 'Pessoas')).toBeVisible();
  const delays = await page
    .locator('.ui-rise')
    .evaluateAll((parts) => parts.map((part) => getComputedStyle(part).animationDelay));
  expect(delays.length).toBeGreaterThan(2);
  expect(new Set(delays).size).toBe(delays.length);
  await page.getByRole('link', { name: 'Filha' }).click();
  await expect(heading(page, 'Filha')).toBeVisible();
  await page.getByRole('button', { name: 'Voltar à Família' }).click();
  await expect(heading(page, 'Pessoas')).toBeVisible();
  await expect(page.locator('app-family-page .ui-rise')).toHaveCount(0);
});

test('reduced motion: no animation runs', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await enter(page);
  await recordMotion(page);
  await expect(heading(page, 'Links esperando')).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar' }).first().click();
  await expect(group(page, 'Links esperando').getByRole('listitem')).toHaveCount(1);
  await page.getByRole('link', { name: 'Filha' }).click();
  await page.getByRole('button', { name: 'Escolher TVs' }).click();
  await page.getByRole('switch', { name: 'TV da Sala' }).click();
  await expect(page.getByRole('button', { name: 'Salvar' })).toBeVisible();
  await page.getByRole('radio', { name: 'Convidado' }).click();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await expect(page.getByRole('button', { name: 'Retomar' })).toBeVisible();
  // The tone of a pressed control is not movement, and the wait pulses so that it does not look frozen.
  const still = ['filter', 'ui-pulse', 'ui-wait-in'];
  expect((await motionSeen(page)).filter((name) => !still.includes(name))).toEqual([]);
});

test('only what may move moves', async ({ page }) => {
  await enter(page);
  await recordMotion(page);
  await expect(heading(page, 'Links esperando')).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar' }).first().click();
  await expect(group(page, 'Links esperando').getByRole('listitem')).toHaveCount(1);
  await page.getByRole('link', { name: 'Filha' }).click();
  await page.getByRole('button', { name: 'Escolher TVs' }).click();
  await page.getByRole('switch', { name: 'TV da Sala' }).click();
  await page.getByRole('button', { name: 'Pausar' }).click();
  await expect(page.getByRole('button', { name: 'Retomar' })).toBeVisible();
  await page.getByRole('radio', { name: /^Domingo/ }).click();
  await page.getByRole('button', { name: 'Ver Mais' }).click();
  await expect(page.locator('app-family-activity li')).toHaveCount(13);
  await settle(page);
  const moved = new Set(await motionSeen(page));
  const allowed = [
    ...['transform', 'opacity', 'scale', 'rotate', 'grid-template-rows', 'filter'],
    ...['ui-rise', 'ui-collapse-in', 'ui-collapse-out', 'family-in', 'usage-grow', 'usage-in'],
    // The color of what is pressed or chosen, and the drawing of the wait.
    ...['background-color', 'ui-shimmer', 'ui-wait-in'],
  ];
  expect([...moved].filter((name) => !allowed.includes(name))).toEqual([]);
  expect(moved).toContain('ui-collapse-out');
  expect(moved).toContain('family-in');
});

for (const [screen, path, parts] of [
  ['Família', '/familia', ['.start, .button', '.ui-section-label', '.ui-group', '.ui-row']],
  ['Convidar', '/familia/convidar', ['.ui-section-label', '.ui-group', '.ui-row']],
  ['A Família Usa', '/familia/mudar', ['.ui-section-label', '.ui-group', '.ui-row']],
  [
    'a person',
    `/familia/pessoa/${DAUGHTER}`,
    ['.who', '.ui-section-label', '.ui-group', '.ui-row'],
  ],
] as const) {
  test(`nothing moves when the list arrives: ${screen}`, async ({ context, page }) => {
    family.links = [];
    family.before.tv = {};
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await context.route('**/api/v1/identity/household/things', async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto(path);
    await expect(page.locator('app-family-shape')).toBeVisible();
    await settle(page);
    const places = () => Promise.all(parts.map((part) => top(page, `main :is(${part})`)));
    const before = await places();
    release();
    await expect(page.locator('app-family-shape')).toHaveCount(0);
    await expect(page.locator('main .ui-group').first()).toBeVisible();
    await settle(page);
    const after = await places();
    for (const [at, part] of parts.entries()) {
      expect(Math.abs(after[at] - before[at]), part).toBeLessThanOrEqual(1);
    }
  });
}

for (const [screen, path] of [
  ['Família', '/familia'],
  ['Convidar', '/familia/convidar'],
  ['A Família Usa', '/familia/mudar'],
  ['a person', `/familia/pessoa/${DAUGHTER}`],
] as const) {
  test(`the drawing of the wait is as tall as the page: ${screen}`, async ({ context, page }) => {
    await page.setViewportSize({ width: 390, height: 790 });
    // Three people with nothing below the name, and no group that is read apart or only some have.
    Object.assign(family, { links: [], others: [] });
    family.before.tv = {};
    family.own!.members = [DAUGHTER, PAUSED, VISIT].map((id) => person(id, 'Filha'));
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await context.route('**/api/v1/identity/household/things', async (route) => {
      await held;
      await route.fallback();
    });
    await page.goto(path);
    await expect(page.locator('app-family-shape')).toBeVisible();
    await settle(page);
    const drawn = await groupBoxes(page);
    release();
    await expect(page.locator('app-family-shape')).toHaveCount(0);
    await expect(page.locator('main .ui-group').first()).toBeVisible();
    await settle(page);
    const real = await groupBoxes(page);
    test.info().annotations.push({ type: 'groups', description: JSON.stringify({ drawn, real }) });
    expect(drawn).toHaveLength(real.length);
    for (const [at, { top, height }] of real.entries()) {
      expect(Math.abs(drawn[at].top - top), `top of group ${at + 1}`).toBeLessThanOrEqual(1);
      expect(Math.abs(drawn[at].height - height), `height of group ${at + 1}`).toBeLessThanOrEqual(
        1,
      );
    }
  });
}

for (const [screen, path] of [
  ['A Família Usa', '/familia/mudar'],
  ['a person', `/familia/pessoa/${DAUGHTER}`],
] as const) {
  test(`the button that saves only grows when it opens and only shrinks when it leaves: ${screen}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 790 });
    await page.goto(path);
    await expect(page.getByRole('switch', { name: 'Lista de compras' })).toBeVisible();
    await settle(page);
    const opening = await barHeights(page, 'Lista de compras');
    await expect(page.getByRole('button', { name: 'Salvar' })).toBeVisible();
    const leaving = await barHeights(page, 'Lista de compras');
    await expect(page.getByRole('button', { name: 'Salvar' })).toHaveCount(0);
    test.info().annotations.push({
      type: 'heights',
      description: JSON.stringify({ opening, leaving }),
    });
    expect(opening).toEqual([...opening].sort((a, b) => a - b));
    expect(opening[0]).toBeLessThan(opening.at(-1)!);
    expect(leaving).toEqual([...leaving].sort((a, b) => b - a));
    expect(leaving.at(-1)).toBeLessThan(leaving[0]);
  });
}

test('the PC is a notebook: its base is wider than its screen, unlike the TV', async ({ page }) => {
  await page.goto('/familia/convidar');
  await expect(page.getByRole('switch', { name: 'Todos os PCs' })).toBeVisible();
  const icon = (name: string) =>
    page
      .locator('label.ui-row')
      .filter({ hasText: name })
      .locator('path')
      .evaluateAll((paths: SVGPathElement[]) => ({
        layers: paths.map((path) => path.getAttribute('class')),
        widths: paths.map((path) => path.getBBox().width),
      }));
  const [pc, tv] = [await icon('Todos os PCs'), await icon('Todas as TVs')];
  expect(pc.layers).toEqual(['fill', 'line', 'solid']);
  expect(pc.layers).toEqual(tv.layers);
  // The first layer is the screen; the outline also has what holds it.
  expect(pc.widths[1]).toBeGreaterThan(pc.widths[0] + 2);
  expect(tv.widths[1]).toBe(tv.widths[0]);
});

test('the focus goes to the next row when one leaves', async ({ page }) => {
  await page.goto('/familia');
  const links = group(page, 'Links esperando');
  await expect(links.getByRole('listitem')).toHaveCount(2);
  await links.getByRole('button', { name: 'Cancelar' }).first().focus();
  await page.keyboard.press('Enter');
  await expect(links.getByRole('listitem')).toHaveCount(1);
  await expect(links.getByRole('button', { name: 'Cancelar' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(links).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Convidar' })).toBeFocused();
  expect(family.writes.map(({ route }) => route)).toEqual([
    `POST /invites/${LINK}/revoke`,
    `POST /invites/${OTHER_LINK}/revoke`,
  ]);
});

test('the button that saves stays in the window and never covers what was just changed', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 560 });
  await page.goto(`/familia/pessoa/${DAUGHTER}`);
  const save = page.getByRole('button', { name: 'Salvar' });
  await expect(page.getByRole('switch', { name: 'Ar da Sala' })).toBeVisible();
  await expect(save).toHaveCount(0);
  const box = (selector: string) =>
    page.locator(selector).evaluate((element) => element.getBoundingClientRect().toJSON());
  for (const name of ['Todas as TVs', 'Todos os PCs', 'Ar da Sala', 'Lista de compras']) {
    const row = page.locator('label.ui-row').filter({ hasText: name });
    // The worst place: the row is the last one in sight.
    await row.evaluate((element) => element.scrollIntoView({ block: 'end' }));
    await row.click();
    await expect(save).toBeInViewport({ ratio: 1 });
    const bar = async () => (await box('.save')).top as number;
    await expect
      .poll(async () => {
        const { bottom } = await row.evaluate((e) => e.getBoundingClientRect().toJSON());
        return bottom - (await bar());
      })
      .toBeLessThanOrEqual(1);
    await row.click();
    await expect(save).toHaveCount(0);
  }
  // At the end of the page it rests above what pauses and removes.
  await page.getByRole('switch', { name: 'Ar da Sala' }).click();
  await settle(page);
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  const last = await box('.last');
  expect((await box('.save')).bottom).toBeLessThanOrEqual(last.top);
  await expect(page.getByRole('button', { name: 'Remover' })).toBeInViewport({ ratio: 1 });
});

test('a tap during the movement is not lost', async ({ page }) => {
  await enter(page);
  // The groups are still coming in.
  await page.getByRole('link', { name: 'Filha' }).click({ force: true });
  await expect(heading(page, 'Filha')).toBeVisible();
});

const SCREENS = [
  ['Família', '/familia'],
  ['Convidar', '/familia/convidar'],
  ['A Família Usa', '/familia/mudar'],
  ['a person', `/familia/pessoa/${VISIT}`],
] as const;

for (const width of [360, 412, 1280]) {
  for (const [screen, path] of SCREENS) {
    test(`${screen} is sound at ${width} px, light and dark, with a name of 40 letters`, async ({
      page,
    }) => {
      expect(LONG_NAME).toHaveLength(40);
      const [first, , visit] = family.own!.members;
      family.own!.members = [
        { ...first, displayName: LONG_NAME },
        person(PAUSED, LONG_NAME, { paused: true }),
        { ...visit, displayName: LONG_NAME },
      ];
      await page.setViewportSize({ width, height: 800 });
      await page.goto(path);
      await expect(page.locator('main .ui-group').first()).toBeVisible();
      if (path !== '/familia') {
        await page.getByRole('button', { name: 'Escolher PCs' }).click();
        await page.getByRole('switch', { name: 'Mesa' }).click();
        const blocks = screen === 'a person' ? 1 : 0;
        await expect(page.locator('app-usage-week')).toHaveCount(blocks);
        await expect(page.locator('app-family-activity li')).toHaveCount(3 * blocks);
      } else await expect(heading(page, 'Links esperando')).toBeVisible();
      for (const colorScheme of ['light', 'dark'] as const) {
        await page.emulateMedia({ colorScheme });
        await settle(page);
        await expectNoHorizontalScroll(page);
        expect(await smallTargets(page)).toEqual([]);
        await expectNoA11yViolations(page);
        const shots = process.env['FAMILY_SHOTS'];
        if (shots) {
          const name = `${path.split('/')[2] ?? 'familia'}-${width}-${colorScheme}`;
          await page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
        }
      }
      const cut = await page
        .locator('main :is(.ui-row-title, h2, .ui-btn, .ui-chip, .total, .module strong)')
        .evaluateAll((texts) =>
          texts.filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent?.trim()),
        );
      expect(cut).toEqual([]);
    });
  }
}

test('with nobody in the family it says what it is for', async ({ page }) => {
  Object.assign(family, { own: null, links: [], others: [] });
  family.before.tv = {};
  await page.goto('/familia');
  await expect(
    page.getByText('Quem você convida usa o que é seu, pelo tempo que você escolher.'),
  ).toBeVisible();
  expect(await controls(page)).toEqual(['link Convidar']);
  await expect(page.locator('app-family-page section')).toHaveCount(0);
});

import type { Locator, Page } from '@playwright/test';
import {
  allQuick,
  cools,
  fourWays,
  heats,
  makeUnit,
  withControl,
} from '../src/app/modules/climate/climate-test-kit';
import type { ClimateUnit } from '../src/app/modules/climate/climate-types';
import { type IdentityMock, mockIdentityApi } from './auth/identity-mock';
import { ClimateMock, mockClimateApi } from './climate-mock';
import { HOLDER, mockFamilyApi, person } from './family/family-mock';
import { expect, expectNoHorizontalScroll, test } from './fixtures';
import { expectNoA11yViolations, settle, smallTargets } from './screens/screen-helpers';
import { installFakeEventSource } from './tv/tv-mock';

// The API is mocked by Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let climate: ClimateMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  climate = await mockClimateApi(context);
  await installFakeEventSource(page);
});

async function open(page: Page, ...units: ClimateUnit[]) {
  climate.units = units;
  await page.goto('/ar');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(units[0].name);
  await expect(page.locator('app-update-skeleton .ui-skeleton')).toHaveCount(0);
  await settle(page);
}

const commands = () =>
  climate.requests.filter(({ method }) => method !== 'GET').map(({ body }) => body);
const more = async (page: Page) => {
  await page.getByRole('button', { name: 'Mais opções' }).click();
  await settle(page);
  return page.getByRole('dialog', { name: 'Mais', exact: true });
};
const box = async (target: Locator) => (await target.boundingBox())!;
const toScroll = (page: Page) =>
  page.evaluate(() => {
    const root = document.scrollingElement!;
    return root.scrollHeight - root.clientHeight;
  });

/** A control of each kind that opens, slides or counts, with ids the screen does not know. */
function everyKind(): ClimateUnit {
  let unit = withControl(heats(), {
    id: 'x1',
    kind: 'range',
    place: 'air',
    label: 'Força',
    value: 2,
    min: 1,
    max: 7,
    step: 1,
  });
  unit = withControl(unit, {
    id: 'x2',
    kind: 'choice',
    place: 'air',
    label: 'Lado',
    value: 'a',
    options: [
      { id: 'a', label: 'Um' },
      { id: 'b', label: 'Dois' },
      { id: 'c', label: 'Todos' },
    ],
  });
  return withControl(unit, {
    id: 'x3',
    kind: 'choice',
    place: 'comfort',
    label: 'Perfil',
    value: 'a',
    options: [
      { id: 'a', label: 'Bem devagar' },
      { id: 'b', label: 'Muito rápido' },
      { id: 'c', label: 'Equilibrado' },
    ],
  });
}

for (const [width, height] of [
  [390, 664],
  [360, 640],
] as const) {
  test(`the keys are whole without scrolling and the rows come below, ${width} x ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, cools());
    expect(await toScroll(page)).toBe(0);
    const places = async () => [
      await box(page.locator('.ring')),
      await box(page.locator('.bottom')),
    ];
    const before = await places();

    for (const unit of [fourWays(true), everyKind()]) {
      await open(page, unit);
      const keys = ['.ring', '.modes', '.winds >> nth=0'];
      if (unit.state.target !== null) keys.push('.pill');
      for (const key of keys) {
        const { y, height: tall } = await box(page.locator(key).first());
        expect(y, key).toBeGreaterThanOrEqual(0);
        expect(y + tall, key).toBeLessThanOrEqual(height);
      }
      // The rows below move nothing of what was there.
      expect(await places()).toEqual(before);
      const row = await box(page.locator('.air .ui-row').first());
      const bottom = await box(page.locator('.bottom'));
      expect(row.y).toBeGreaterThanOrEqual(bottom.y + bottom.height);
      // The edge of the first row says that there is more below.
      expect(row.y).toBeLessThan(height);
      expect(await toScroll(page)).toBeGreaterThan(0);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
    }

    const sheet = await more(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    for (const title of await sheet.locator('.ui-row-title').all())
      expect((await box(title)).height).toBeLessThan(30);
  });
}

for (const width of [320, 360, 412])
  test(`no horizontal scroll at ${width} px, and every key is at least 44 px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 412 ? 800 : 640 });
    for (const unit of [allQuick(), allQuick(false), fourWays(true), cools()]) {
      await open(page, unit);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      const keys = page.locator('app-climate-quick .quick-key');
      const wanted = unit.id === 'Estudo' ? 6 : unit.id === 'Loja' ? 2 : 0;
      await expect(keys).toHaveCount(wanted);
      // One row, each word whole inside its key, and the whole control in sight.
      const fits = await keys.evaluateAll((all) => [
        new Set(all.map((key) => key.getBoundingClientRect().top)).size <= 1,
        all.every((key) => key.querySelector('.word')!.clientWidth <= key.clientWidth),
      ]);
      expect(fits).toEqual([true, true]);
      const bottom = await box(page.locator('.bottom'));
      expect(bottom.y + bottom.height).toBeLessThanOrEqual(page.viewportSize()!.height);
    }
  });

for (const colorScheme of ['light', 'dark'] as const) {
  test(`every control is readable, blocked or not, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 640 });
    for (const unit of [cools(), everyKind(), fourWays(true), fourWays(false)]) {
      await open(page, unit);
      await expectNoA11yViolations(page);
      if (!(await page.getByRole('button', { name: 'Mais opções' }).count())) continue;
      const sheet = await more(page);
      await expectNoA11yViolations(page);
      const profile = sheet.getByRole('button', { name: /^Perfil/ });
      if (!(await profile.count())) continue;
      climate.failNext = { status: 422, kind: 'climate-not-supported' };
      await profile.click();
      await settle(page);
      await expectNoA11yViolations(page);
      await page.getByRole('button', { name: 'Muito rápido' }).click();
      await expect(sheet.getByRole('alert')).toHaveText('Este ar não aceita esse ajuste.');
      await settle(page);
      await expectNoA11yViolations(page);
    }
  });
}

test('a unit with quick keys only has everything in sight', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page, heats());
  expect(await toScroll(page)).toBe(0);
  await page.getByRole('button', { name: 'Sobe e Desce' }).click();
  await expect(page.getByRole('button', { name: 'Sobe e Desce', pressed: true })).toBeVisible();
  await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
  await page.getByRole('button', { name: 'Timer para desligar' }).click();
  await expect(page.getByRole('dialog', { name: 'Desligar o ar?' })).toBeVisible();
  expect(commands()).toEqual([{ set: { swingVertical: true } }]);
});

test('the keyboard works each kind of control, and Escape closes one sheet at a time', async ({
  page,
}) => {
  await open(page, everyKind());
  const swing = page.getByRole('button', { name: 'Sobe e Desce' });
  await swing.focus();
  await page.keyboard.press('Space');
  await expect(swing).toHaveAttribute('aria-pressed', 'true');
  const later = page.getByRole('button', { name: /^Timer para desligar/ });
  await page.keyboard.press('Tab');
  await expect(later).toBeFocused();
  await page.keyboard.press('Enter');
  const power = page.getByRole('dialog', { name: 'Desligar o ar?' });
  await expect(power).toBeVisible();
  await page.keyboard.press('Escape');
  // The window stays on top while it fades out, and a second Escape would still go to it.
  await expect(power).toHaveCount(0);
  await expect(later).toBeFocused();
  await page.getByRole('button', { name: 'Menos Força' }).focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('group', { name: 'Força' }).getByRole('status')).toHaveText('3');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Lado Dois' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Lado Dois' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
  expect(Object.assign({}, ...commands().map((body) => (body as { set: object }).set))).toEqual({
    swingVertical: true,
    x1: 3,
    x2: 'b',
  });

  const opener = page.getByRole('button', { name: 'Mais opções' });
  await opener.focus();
  await page.keyboard.press('Enter');
  const sheet = page.getByRole('dialog', { name: 'Mais', exact: true });
  const profile = sheet.getByRole('button', { name: /^Perfil/ });
  await profile.focus();
  await page.keyboard.press('Enter');
  const options = page.getByRole('dialog', { name: 'Perfil' });
  await expect(options).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(options).toHaveCount(0);
  await expect(profile).toBeFocused();
  await expect(sheet).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('a screen reader hears the name, the state and why a control is blocked', async ({ page }) => {
  await open(page, fourWays(false));
  await expect(page.locator('.air')).toMatchAriaSnapshot(`
    - list:
      - listitem:
        - text: Vento em Volta Ligue o ar
        - switch "Vento em Volta Ligue o ar" [disabled]
  `);
  await expect(page.locator('app-climate-quick')).toMatchAriaSnapshot(`
    - group "Funções":
      - button "Econômico, modo Eco" [disabled] [pressed]
      - text: Ligue o ar
      - button "Timer para desligar" [disabled]
      - text: Ligue o ar
  `);
  await expect(
    page.getByRole('button', { name: 'Econômico, modo Eco' }),
  ).toHaveAccessibleDescription('Ligue o ar');
  await expect(await more(page)).toMatchAriaSnapshot(`
    - dialog "Mais":
      - heading "Mais" [level=2]
      - button "Fechar"
      - list:
        - listitem: Filtro 67%
        - listitem: Defeito Nenhum
      - link "Compartilhar"
  `);
});

test('with reduced motion the new rows and sheets do not move', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await open(page, everyKind());
  const moving = () => page.evaluate(() => document.getAnimations().length);
  await page.getByRole('button', { name: 'Sobe e Desce' }).click();
  expect(await moving()).toBe(0);
  await page.getByRole('button', { name: 'Lado Dois' }).click();
  expect(await moving()).toBe(0);
  await page.getByRole('button', { name: 'Mais opções' }).click();
  await page.getByRole('button', { name: /^Perfil/ }).click();
  await expect(page.getByRole('dialog', { name: 'Perfil' })).toBeVisible();
  expect(await moving()).toBe(0);
});

test('turns every unit off with one request and names the one that stayed on', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page, cools(), heats(), fourWays(true));
  climate.stubborn = ['Quarto'];
  await page.getByRole('button', { name: 'Desligar Sala' }).click();
  const all = page.getByRole('button', { name: 'Desligar Tudo' });
  await expect(all).toContainText('Sala, Quarto e Loja');
  await settle(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
  await all.click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveText('Não desligou: Quarto.');
  await expect(page.getByRole('button', { name: 'Ligar Sala' })).toBeVisible();
  await settle(page);
  await expectNoA11yViolations(page);
  expect(climate.requests.filter(({ path }) => path === 'units/off')).toHaveLength(1);
});

test('"Compartilhar" opens "Convidar" of the family with the unit chosen', async ({
  context,
  page,
}) => {
  await mockFamilyApi(context, identity);
  await page.setViewportSize({ width: 360, height: 640 });
  await open(page, makeUnit('00000000-0000-4000-8000-000000000131', { name: 'Ar da Sala' }));
  const sheet = await more(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
  await sheet.getByRole('link', { name: 'Compartilhar' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Convidar' })).toBeVisible();
  await expect(page.getByRole('switch', { name: 'Ar da Sala' })).toBeChecked();
  await expect(page.getByRole('switch', { checked: true })).toHaveCount(1);
});

for (const colorScheme of ['light', 'dark'] as const) {
  test(`a received unit says whose it is and until when, in one line, ${colorScheme}`, async ({
    context,
    page,
  }) => {
    (await mockFamilyApi(context, identity)).others = [
      { members: [person(HOLDER, 'Bia', { isOwner: true })] },
    ];
    const end = new Date();
    end.setDate(end.getDate() + 3);
    end.setHours(23, 59, 0, 0);
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 360, height: 640 });
    const sala = makeUnit('Sala', { sharedBy: HOLDER, until: end.toISOString() });
    await open(page, sala, makeUnit('Quarto', { sharedBy: HOLDER }), makeUnit('Loja'));
    const said = page.locator('.strip app-received-from');
    await expect(said).toHaveText(/^\s*De Bia\s+Até .+, 23h59\s*$/);
    expect((await box(said)).height).toBeLessThan(28);
    await expect(page.getByRole('button', { name: 'Mais opções' })).toHaveCount(0);

    // What the unit does comes and goes under it, and nothing else moves.
    const before = await box(page.locator('.ring'));
    climate.units[0] = { ...sala, state: { ...sala.state, offInMinutes: 90 } };
    await page.getByRole('button', { name: 'Mais um grau' }).click();
    await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
    await expect(page.getByText(/^Desliga em/)).toBeVisible();
    expect(await box(page.locator('.ring'))).toEqual(before);
    await expectNoHorizontalScroll(page);
    await expectNoA11yViolations(page);

    await page.getByRole('button', { name: 'Sala, trocar de ar' }).click();
    const lines = page.getByRole('dialog').locator('app-received-from');
    await expect(lines).toHaveText([/De Bia\s+Até .+, 23h59/, /^\s*De Bia\s*$/]);
    await settle(page);
    for (const at of [0, 1]) expect((await box(lines.nth(at))).height).toBeLessThan(28);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
  });
}

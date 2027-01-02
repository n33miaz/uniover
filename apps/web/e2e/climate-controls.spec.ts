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
import { expect, expectNoHorizontalScroll, screenshot, test } from './fixtures';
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
    // Layout only. Without motion the opening skeleton and the entrances leave no animation to wait for.
    await page.emulateMedia({ reducedMotion: 'reduce' });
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

const SIZES = [
  [412, 915],
  [1280, 800],
] as const;

for (const [width, height] of SIZES) {
  test(`the readings stay in the same place while a change is sent and confirmed, ${width} x ${height}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await open(page, allQuick());
    const seen = await page.evaluateHandle(() => {
      const places = new Set<string>();
      const words = new Set<string>();
      const frame = () => {
        for (const piece of ['.room', '.ring', '.quick', '.bottom']) {
          const { left, top } = document.querySelector(piece)!.getBoundingClientRect();
          places.add(`${piece} ${left} ${top}`);
        }
        words.add(document.querySelector('.says')!.textContent!.trim());
        requestAnimationFrame(frame);
      };
      frame();
      return { read: () => ({ places: [...places], words: [...words].join() }) };
    });
    await page.getByRole('button', { name: 'Mais um grau' }).click();
    await expect(page.getByText('Confirmado pelo ar')).toBeVisible();
    await settle(page);
    const { places, words } = await seen.evaluate((all) => all.read());
    expect(words).toMatch(/^,.*Enviando.*Confirmado pelo ar/);
    expect(places).toHaveLength(4);
  });

  test(`the groups under the ring have equal distances, ${width} x ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    for (const unit of [allQuick(), allQuick(false), fourWays(true)]) {
      await open(page, unit);
      const [quick, pill, modes, winds] = [
        await box(page.locator('.quick')),
        await box(page.locator('.pill')),
        await box(page.locator('.modes')),
        await box(page.locator('.bottom .winds')),
      ];
      const above = modes.y - quick.y - quick.height;
      const below = winds.y - modes.y - modes.height;
      expect(Math.abs(above - below)).toBeLessThanOrEqual(1);
      expect(below).toBeGreaterThanOrEqual(12);
      expect(below).toBeLessThanOrEqual(24);
      // The pill begins with the modes and ends with the wind.
      expect(pill.y).toBeCloseTo(modes.y, 0);
      expect(pill.y + pill.height).toBeCloseTo(winds.y + winds.height, 0);
    }
  });
}

/** How much each line of pixels of `target` changes, from 0 to 255, when `change` runs. */
async function linesChanged(page: Page, target: Locator, change: () => Promise<unknown>) {
  // The page is shot and cut to the target: a direct screenshot makes WebKit report the sheet the tool injects.
  const clip = await box(target);
  const shoot = async () => (await screenshot(page, undefined, { clip })).toString('base64');
  const before = await shoot();
  await change();
  const after = await shoot();
  return page.evaluate(
    async (shots) => {
      const [was, is] = await Promise.all(
        shots.map(async (shot) => {
          const bytes = Uint8Array.from(atob(shot), (letter) => letter.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
          const canvas = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
          canvas.drawImage(image, 0, 0);
          return canvas.getImageData(0, 0, image.width, image.height);
        }),
      );
      return Array.from({ length: is.height }, (_, line) => {
        let most = 0;
        for (let at = line * is.width * 4; at < (line + 1) * is.width * 4; at++)
          most = Math.max(most, Math.abs(is.data[at] - was.data[at]));
        return most;
      });
    },
    [before, after],
  );
}

for (const key of ['plus', 'minus'] as const)
  test(`the light of a key does not reach the middle of the pill, ${key}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width: 412, height: 915 });
    await open(page, allQuick());
    const lines = await linesChanged(page, page.locator('.pill'), () =>
      page.locator(`.pill-btn.${key}`).evaluate((button) => button.classList.add('lit')),
    );
    if (key === 'minus') lines.reverse();
    const middle = lines.length / 2;
    const strongest = Math.max(...lines);
    expect(strongest).toBeGreaterThan(15);
    // It is strongest at the key, and nothing of it is left from a little before the middle on.
    expect(lines.indexOf(strongest)).toBeLessThan(middle * 0.66);
    expect(Math.max(...lines.slice(Math.floor(middle * 0.92)))).toBeLessThanOrEqual(1);
    // No line of pixels is a border: each one is close to the next.
    const inside = lines.slice(Math.floor(middle * 0.5));
    for (let at = 1; at < inside.length; at++)
      expect(Math.abs(inside[at] - inside[at - 1])).toBeLessThanOrEqual(strongest / 6);
  });

test('the degrees that glide fade at the edges, without a cut', async ({ page }) => {
  await open(page, allQuick());
  const [clip, mask] = await page.locator('.number').evaluate((number) => {
    number.classList.add('gliding');
    const around = number.querySelector('.roll')!.parentElement!;
    return [getComputedStyle(number).overflow, getComputedStyle(around).maskImage];
  });
  expect(clip).toBe('visible');
  expect(mask).toMatch(/^linear-gradient\(.*rgba\(0, 0, 0, 0\)/);
});

/** The contrast of the words and drawings of each group with what is behind them, every opacity counted. */
const contrasts = (page: Page, selectors: readonly string[]) =>
  page.evaluate((all) => {
    const canvas = new OffscreenCanvas(1, 1).getContext('2d', { willReadFrequently: true })!;
    const paint = (layers: readonly (readonly [string, number])[]) => {
      canvas.globalAlpha = 1;
      canvas.fillStyle = '#fff';
      canvas.fillRect(0, 0, 1, 1);
      for (const [color, alpha] of layers) {
        canvas.globalAlpha = alpha;
        canvas.fillStyle = color;
        canvas.fillRect(0, 0, 1, 1);
      }
      const [red, green, blue] = [...canvas.getImageData(0, 0, 1, 1).data].map((value) => {
        const part = value / 255;
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
    };
    return all.flatMap((selector) =>
      [...document.querySelectorAll(selector)].map((word) => {
        const line: Element[] = [];
        for (let at: Element | null = word; at; at = at.parentElement) line.unshift(at);
        let alpha = 1;
        const layers = line.flatMap((element) => {
          const style = getComputedStyle(element);
          alpha *= Number(style.opacity);
          const own: [string, number][] = [[style.backgroundColor, alpha]];
          // The slide under the chosen wind is drawn by the switch.
          if (element.matches('.wind[aria-pressed="true"]'))
            own.push([getComputedStyle(element.parentElement!, '::before').backgroundColor, 1]);
          return own;
        });
        const [ink, behind] = [
          paint([...layers, [getComputedStyle(word).color, alpha]]),
          paint(layers),
        ];
        const ratio = (Math.max(ink, behind) + 0.05) / (Math.min(ink, behind) + 0.05);
        return { selector, ratio };
      }),
    );
  }, selectors);

for (const colorScheme of ['light', 'dark'] as const)
  test(`the words of a unit that is off have a contrast of at least 4.5, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await page.setViewportSize({ width: 412, height: 915 });
    await open(page, allQuick(false));
    const groups = ['.quick-key .word', '.bottom .key', '.wind', '.pill-btn app-tv-icon', '.scale'];
    const found = await contrasts(page, [...groups, '.key[aria-pressed="true"] .fill']);
    expect(found).toHaveLength(6 + 5 + 4 + 2 + 1 + 1);
    expect(found.filter(({ ratio }) => ratio < 4.5)).toEqual([]);
    // The same quiet look in the three groups: no dashes, no shadow, one ink for what is not chosen.
    const looks = await page.evaluate(() =>
      ['.quick-key:not(.on)', '.key[aria-pressed="false"] .disc', '.pill', '.winds'].map((key) => {
        const { borderStyle, boxShadow } = getComputedStyle(document.querySelector(key)!);
        return `${borderStyle} ${boxShadow}`;
      }),
    );
    expect(new Set(looks)).toEqual(new Set(['solid none']));
    const inks = await page.evaluate(() =>
      [
        '.quick-key:not(.on)',
        '.key[aria-pressed="false"]',
        '.wind[aria-pressed="false"]',
        '.plus',
      ].map((key) => getComputedStyle(document.querySelector(key)!).color),
    );
    expect(new Set(inks).size).toBe(1);

    climate.units = [{ ...allQuick(), online: false }];
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Ar sem Conexão' })).toBeVisible();
    await settle(page);
    await expect(page.locator('.head .power')).toBeDisabled();
    const [power] = await contrasts(page, ['.head .power app-tv-icon']);
    expect(power.ratio).toBeGreaterThanOrEqual(4.5);
  });

// One case for each unit: the scans of the four together do not fit in the time of one case.
const READABLE: readonly (readonly [string, () => ClimateUnit])[] = [
  ['a unit that cools', cools],
  ['a unit with every kind of control', everyKind],
  ['a unit with four ways that is on', () => fourWays(true)],
  ['a unit with four ways that is off', () => fourWays(false)],
];

for (const colorScheme of ['light', 'dark'] as const)
  for (const [which, unit] of READABLE) {
    test(`every control is readable, blocked or not, ${which}, ${colorScheme}`, async ({
      page,
    }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await page.setViewportSize({ width: 360, height: 640 });
      await open(page, unit());
      await expectNoA11yViolations(page);
      if (!(await page.getByRole('button', { name: 'Mais opções' }).count())) return;
      const sheet = await more(page);
      await expectNoA11yViolations(page);
      const profile = sheet.getByRole('button', { name: /^Perfil/ });
      if (!(await profile.count())) return;
      climate.failNext = { status: 422, kind: 'climate-not-supported' };
      await profile.click();
      await settle(page);
      await expectNoA11yViolations(page);
      await page.getByRole('button', { name: 'Muito rápido' }).click();
      await expect(sheet.getByRole('alert')).toHaveText('Este ar não aceita esse ajuste.');
      await settle(page);
      await expectNoA11yViolations(page);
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

/** As many made-up units as asked: on, off, without connection and in every mode. */
function home(count: number): ClimateUnit[] {
  const units = [
    makeUnit('Sala', { state: { target: 22 } }),
    makeUnit('Quarto', { state: { mode: 'heat', target: 24 } }),
    makeUnit('Suíte', { state: { power: false } }),
    makeUnit('Escritório', { state: { mode: 'dry' } }),
    makeUnit('Cozinha', { state: { mode: 'fan' } }),
    makeUnit('Varanda', { online: false }),
    makeUnit('Área de Serviço', { state: { mode: 'auto' } }),
    makeUnit('Ateliê', { state: { power: false } }),
  ];
  return units.slice(0, count);
}

for (const [width, height] of [
  [360, 640],
  [390, 780],
  [768, 1024],
  [1300, 800],
] as const)
  test(`every unit is in the row under the header, ${width} x ${height}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.setViewportSize({ width, height });
    const row = page.getByRole('group', { name: 'Ares da casa' });
    for (const count of [2, 6, 8]) {
      await open(page, ...home(count));
      await expect(row.getByRole('button')).toHaveCount(count);
      await expectNoHorizontalScroll(page);
      expect(await toScroll(page)).toBe(0);
      expect(await smallTargets(page)).toEqual([]);
      const [line, strip, ring, bottom] = [
        await box(row),
        await box(page.locator('.strip')),
        await box(page.locator('.ring')),
        await box(page.locator('.bottom')),
      ];
      expect(line.y + line.height).toBeLessThanOrEqual(strip.y);
      expect(ring.width).toBeGreaterThanOrEqual(176);
      expect(bottom.y + bottom.height).toBeLessThanOrEqual(height);
      // Up to six are whole; the eighth is out of sight until the row goes sideways.
      const hides = await row.evaluate((all) => all.scrollWidth - all.clientWidth);
      if (count <= 6) expect(hides).toBe(0);
      else if (width < 400) expect(hides).toBeGreaterThan(0);
    }
    await row.getByRole('button', { name: 'Ateliê' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Ateliê');
    await expect(row.getByRole('button', { name: 'Ateliê' })).toBeInViewport({ ratio: 0.98 });
  });

for (const colorScheme of ['light', 'dark'] as const)
  test(`the row of the units is readable, ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    await open(page, ...home(7));
    await expectNoA11yViolations(page);
    // A unit without connection keeps the row, so the others are one touch away.
    await page.getByRole('button', { name: 'Varanda, Sem conexão' }).click();
    await expect(page.getByRole('heading', { name: 'Ar sem Conexão' })).toBeVisible();
    await expectNoA11yViolations(page);
    await page.getByRole('button', { name: 'Quarto, Quente, 24 graus' }).click();
    await expect(page.locator('.number')).toHaveText('24°');
  });

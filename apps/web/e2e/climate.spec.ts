import type { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from './auth/identity-mock';
import { ClimateMock, mockClimateApi } from './climate-mock';
import { expect, expectNoHorizontalScroll, test } from './fixtures';
import {
  afterFrames,
  expectNoA11yViolations,
  settle,
  smallTargets,
} from './screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from './tv/tv-mock';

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
const card = (page: Page, name: string) => page.locator('.cards button', { hasText: name });
const commands = () => climate.requests.filter(({ method }) => method !== 'GET');
const readings = () => climate.requests.filter(({ method }) => method === 'GET').length;

/** The screen is there and the skeleton of the opening no longer covers it. */
async function uncovered(page: Page) {
  await expect(page.locator('app-update-skeleton .ui-skeleton')).toHaveCount(0);
  await settle(page);
}

async function open(page: Page) {
  await page.goto('/ar');
  await expect(card(page, 'Sala')).toBeVisible();
  await uncovered(page);
}

test('from the card of the home to a changed degree and a schedule', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('link', { name: 'Ar: Abrir controle' }).click();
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
  await expect(card(page, 'Sala')).toContainText(/desliga às \d\d:\d\d/);
  await expect(page.getByText(/Desliga em (29|30) min/)).toBeVisible();
});

test('with the module off there is no card, the address goes home, and the day has one question', async ({
  page,
}) => {
  climate.on = false;
  await page.goto('/');
  await expect(page.locator('article[data-module="tv"]')).toBeVisible();
  await expect.poll(readings).toBe(1);
  await page.reload();
  await expect(page.locator('article[data-module="tv"]')).toBeVisible();
  await settle(page);
  await expect(page.locator('article[data-module="climate"]')).toHaveCount(0);
  expect(readings()).toBe(1);

  await page.goto('/ar');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('article[data-module="tv"]')).toBeVisible();
});

test('sliding the row changes the unit, with the dots, the number and the choices', async ({
  page,
}) => {
  await open(page);
  await expect(page.locator('.winds button')).toHaveCount(4);
  await card(page, 'Quarto').click();
  await expect(card(page, 'Quarto')).toHaveAttribute('aria-current', 'true');
  await expect(dial(page)).toHaveAttribute('aria-valuemin', '18');
  await expect(page.locator('.number')).toHaveText('26°');
  await expect(page.locator('.modes button')).toHaveText(['Frio', 'Seco']);
  await expect(page.locator('.winds button')).toHaveText(['1', '3']);

  // Halfway between the two units, the number and the color are of neither.
  const between = await page.locator('.cards').evaluate(async (row) => {
    row.style.scrollSnapType = 'none';
    row.scrollLeft = row.scrollLeft / 2;
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    return {
      number: document.querySelector('.number')?.textContent?.trim(),
      tone: row.closest<HTMLElement>('.climate')?.style.getPropertyValue('--tone'),
    };
  });
  expect(between.number).toBe('24°');
  expect(between.tone).toContain('color-mix');
});

test('the finger turns the dial and the last degree is sent once', async ({ page }) => {
  await open(page);
  const ring = (await page.locator('svg.ring').boundingBox())!;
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

const TONES = {
  light: { Frio: '#2f6f9f', Quente: '#b4532a', Seco: '#8a6a12', Vento: '#2f7f6b' },
  dark: { Frio: '#7fc0ee', Quente: '#f09a70', Seco: '#e0bd5c', Vento: '#7fd0b8' },
} as const;

/** The color of the arc and the contrast of all that is painted with the mode in use, as the browser resolves them. */
const paintOf = (page: Page) =>
  page.evaluate(() => {
    const context = document.createElement('canvas').getContext('2d', {
      willReadFrequently: true,
    })!;
    const rgb = (color: string) => {
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      return [...context.getImageData(0, 0, 1, 1).data.slice(0, 3)];
    };
    const luminance = (color: number[]) => {
      const [r, g, b] = color.map((raw) => {
        const v = raw / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a: number[], b: number[]) => {
      const [dark, light] = [luminance(a), luminance(b)].sort((x, y) => x - y);
      return (light + 0.05) / (dark + 0.05);
    };
    const style = (selector: string) => getComputedStyle(document.querySelector(selector)!);
    const pressed = '.modes [aria-pressed="true"]';
    const card = '.cards [aria-current="true"]';
    const tone = rgb(style('.arc').stroke);
    const page = rgb(getComputedStyle(document.body).backgroundColor);
    const back = rgb(style(pressed).backgroundColor);
    // The drawing of the fan is over the light, at its strongest in the middle.
    const light = Number(/rgba\(0, 0, 0, ([\d.]+)\)/.exec(style('.air i').maskImage)![1]);
    const lit = page.map((base, i) => base + (tone[i] - base) * light);
    return {
      tone: '#' + tone.map((part) => part.toString(16).padStart(2, '0')).join(''),
      text: contrast(rgb(style(pressed).color), back),
      icons: {
        chosen: contrast(rgb(style(`${pressed} app-climate-icon`).color), back),
        card: contrast(
          rgb(style(`${card} app-climate-icon`).color),
          rgb(style(card).backgroundColor),
        ),
        arc: contrast(tone, page),
        blades: contrast(tone, lit),
      },
    };
  });

for (const theme of ['light', 'dark'] as const) {
  for (const chosenIn of ['system', 'app'] as const) {
    test(`the modes are painted for the ${theme} theme of the ${chosenIn}, with contrast`, async ({
      page,
    }) => {
      const other = theme === 'light' ? 'dark' : 'light';
      await page.emulateMedia({
        reducedMotion: 'reduce',
        colorScheme: chosenIn === 'system' ? theme : other,
      });
      await open(page);
      if (chosenIn === 'app')
        await page.evaluate(
          (name) => document.documentElement.setAttribute('data-theme', name),
          theme,
        );
      for (const [name, tone] of Object.entries(TONES[theme])) {
        const choice = page.locator('.modes').getByRole('button', { name });
        await choice.click();
        await expect(choice).toHaveAttribute('aria-pressed', 'true');
        await settle(page);
        const paint = await paintOf(page);
        expect(paint.tone, name).toBe(tone);
        expect(paint.text, `${name}, text`).toBeGreaterThanOrEqual(4.5);
        for (const [icon, ratio] of Object.entries(paint.icons))
          expect(ratio, `${name}, ${icon}`).toBeGreaterThanOrEqual(3);
      }
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  test(`each mode has its own color and nothing is out of place, ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
    await open(page);
    const arc = () => page.locator('.arc').evaluate((element) => getComputedStyle(element).stroke);
    const tones = new Set<string>();
    for (const mode of ['Quente', 'Seco', 'Auto', 'Vento', 'Frio']) {
      const choice = page.locator('.modes').getByRole('button', { name: mode });
      await choice.click();
      await expect(choice).toHaveAttribute('aria-pressed', 'true');
      await afterFrames(page);
      tones.add(await arc());
      if (mode === 'Vento') {
        await expect(page.locator('.blades')).toBeVisible();
        await expect(dial(page)).toHaveCount(0);
        await expectNoA11yViolations(page);
      }
    }
    expect(tones.size).toBe(5);

    for (const viewport of [
      { width: 360, height: 640 },
      { width: 1280, height: 800 },
    ]) {
      await page.setViewportSize(viewport);
      await settle(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
      const box = (await dial(page).boundingBox())!;
      expect(Math.abs(box.x + box.width / 2 - viewport.width / 2)).toBeLessThan(10);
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
    await expect(page.getByText('Nenhum ar encontrado nessa conta.')).toBeVisible();
    expect(commands()).toEqual([
      { method: 'PUT', path: 'connection', body: { token: 'synthetic-token', country: 'BR' } },
    ]);
    const kept = await page.evaluate(() =>
      JSON.stringify([{ ...localStorage }, { ...sessionStorage }]),
    );
    expect(kept).not.toContain('synthetic-token');
  });
}

test('the light moves with the mode, and with reduced motion nothing moves', async ({ page }) => {
  const moving = () =>
    page
      .locator('app-climate-dial')
      .evaluate(
        (element) =>
          element.getAnimations({ subtree: true }).filter((a) => a.playState === 'running').length,
      );
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await open(page);
  expect(await moving()).toBe(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(moving).toBe(0);
  await page.getByRole('button', { name: 'Vento', exact: true }).click();
  await expect(page.locator('.blades')).toBeVisible();
  expect(await moving()).toBe(0);
});

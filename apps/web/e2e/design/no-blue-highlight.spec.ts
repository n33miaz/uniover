import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { mockPcApi } from '../pc/pc-mock';
import { emitSse, installFakeEventSource, mockTvApi, sseUrls, TvMock } from '../tv/tv-mock';

// Design rule (DESIGN.md 6.6, "Feedback de toque e foco"): no control may ever show the browser's default blue
// highlight, hover, focus ring or accent. The brand accent is green, so any blue-ish colour that shows up in a
// control's outline, background, border, shadow, accent-color or tap-highlight comes from a user-agent style.
// The spec taps every control of the TV remote and the PC module (Chromium Pixel and WebKit iPhone emulation) and
// reads the computed styles right after the tap.

// The API is mocked by Playwright routes, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

/** Every colour literal a computed value can carry: rgb(), rgba() and the `color(srgb ...)` form of colour-mix(). */
const COLOUR = /rgba?\([^)]*\)|color\(srgb [^)]*\)/g;

function parseColour(text: string): Rgba | null {
  const numbers = text.match(/-?\d*\.?\d+(?:e-?\d+)?%?/g);
  if (!numbers || numbers.length < 3) return null;
  const isSrgb = text.startsWith('color(');
  const channel = (raw: string) => (isSrgb ? parseFloat(raw) * 255 : parseFloat(raw));
  const alphaRaw = numbers[3];
  const alpha =
    alphaRaw === undefined
      ? 1
      : alphaRaw.endsWith('%')
        ? parseFloat(alphaRaw) / 100
        : parseFloat(alphaRaw);
  return { r: channel(numbers[0]), g: channel(numbers[1]), b: channel(numbers[2]), a: alpha };
}

/** Hue 185-265 degrees with real saturation and visible alpha: the cyan-to-blue band the UA highlights use. */
function isBlueish({ r, g, b, a }: Rgba): boolean {
  if (a < 0.05) return false;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta < 24 || max === 0) return false;
  let hue: number;
  if (max === r) hue = ((g - b) / delta) % 6;
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  hue = (hue * 60 + 360) % 360;
  return hue >= 185 && hue <= 265;
}

function blueIn(value: string): string[] {
  return (value.match(COLOUR) ?? []).filter((text) => {
    const parsed = parseColour(text);
    return parsed !== null && isBlueish(parsed);
  });
}

/** What the page reports for one element; run inside the browser. */
interface Probe {
  who: string;
  styles: Record<string, string>;
}

const PROPERTIES = [
  'outline-color',
  'background-color',
  'border-top-color',
  'border-right-color',
  'border-bottom-color',
  'border-left-color',
  'box-shadow',
  'accent-color',
  'caret-color',
  'text-decoration-color',
  '-webkit-tap-highlight-color',
  'filter',
] as const;

async function probeAll(page: Page, selector: string): Promise<Probe[]> {
  return page.evaluate(
    ({ selector, props }) => {
      const out: Probe[] = [];
      const describe = (el: Element) => {
        const id = el.id ? `#${el.id}` : '';
        const cls =
          typeof el.className === 'string' && el.className
            ? `.${el.className.trim().split(/\s+/).join('.')}`
            : '';
        const label = el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 24) ?? '';
        return `${el.tagName.toLowerCase()}${id}${cls}[${label}]`;
      };
      for (const el of Array.from(document.querySelectorAll(selector))) {
        const cs = getComputedStyle(el);
        const styles: Record<string, string> = {};
        for (const prop of props) styles[prop] = cs.getPropertyValue(prop);
        // A UA focus ring is `outline-style: auto`; ours is solid. `auto` is never ours.
        styles['outline-style'] = cs.outlineStyle;
        // Only an outline that is actually drawn counts.
        if (cs.outlineStyle === 'none' || cs.outlineWidth === '0px')
          styles['outline-color'] = 'transparent';
        styles['selection-background'] = getComputedStyle(el, '::selection').backgroundColor;
        out.push({ who: describe(el), styles });
      }
      return out;
    },
    { selector, props: [...PROPERTIES] },
  );
}

function violations(probes: Probe[], phase: string): string[] {
  const found: string[] = [];
  for (const { who, styles } of probes) {
    if (styles['outline-style'] === 'auto')
      found.push(`${phase} ${who}: outline-style auto (UA focus ring)`);
    // `auto` is the UA blue for checkboxes, radios, ranges and progress bars: a component can override the root.
    if (styles['accent-color'] === 'auto')
      found.push(`${phase} ${who}: accent-color auto (UA accent)`);
    for (const [prop, value] of Object.entries(styles)) {
      if (prop === 'outline-style') continue;
      const blue = blueIn(value);
      if (blue.length > 0) found.push(`${phase} ${who}: ${prop} ${blue.join(' ')}`);
    }
  }
  return found;
}

/** Chromium and WebKit expose the selection colour only through the pseudo element. */
async function selectionColour(page: Page): Promise<string> {
  return page.evaluate(() => getComputedStyle(document.body, '::selection').backgroundColor);
}

const CONTROLS =
  'button, a[href], summary, [role="button"], [role="switch"], [role="tab"], input, select, textarea';

async function audit(page: Page, label: string) {
  await settle(page);
  const rest = violations(await probeAll(page, CONTROLS), `${label} rest`);
  expect(rest, 'controls at rest').toEqual([]);

  const selection = await selectionColour(page);
  expect(blueIn(selection), `::selection background (${selection})`).toEqual([]);

  // Tap every enabled control, one at a time, and read its styles (and its ancestors') right away. A tap can open a
  // sheet or navigate, so the page is reopened for each one; `reopen` returns a page at the starting state.
  const total = await page.locator(CONTROLS).count();
  expect(total, `${label}: controls found`).toBeGreaterThan(5);
  return total;
}

/** Styles of the control at `index`, its parent and whatever has focus, read from the live DOM. */
async function readState(page: Page, index: number): Promise<Probe[]> {
  return page.evaluate(
    ({ selector, index, props }) => {
      const out: { who: string; styles: Record<string, string> }[] = [];
      const seen = new Set<Element>();
      const visit = (node: Element | null) => {
        if (!node || seen.has(node) || node === document.body) return;
        seen.add(node);
        const cs = getComputedStyle(node);
        const styles: Record<string, string> = { 'outline-style': cs.outlineStyle };
        for (const prop of props) styles[prop] = cs.getPropertyValue(prop);
        if (cs.outlineStyle === 'none' || cs.outlineWidth === '0px')
          styles['outline-color'] = 'transparent';
        const cls =
          typeof node.className === 'string' && node.className
            ? `.${node.className.trim().split(/\s+/).join('.')}`
            : '';
        styles['selection-background'] = getComputedStyle(node, '::selection').backgroundColor;
        out.push({ who: `${node.tagName.toLowerCase()}${cls}`, styles });
      };
      const el = document.querySelectorAll(selector)[index] ?? null;
      visit(el);
      visit(el?.parentElement ?? null);
      const active = document.activeElement;
      if (active && active !== document.body) visit(active);
      return out;
    },
    { selector: CONTROLS, index, props: [...PROPERTIES] },
  );
}

/**
 * Holds the pointer down on the control, reads the pressed (`:active`) styles while it is still down, then moves away
 * before releasing so no click fires. A tap alone is sampled after the finger is up and misses press-only blue.
 */
async function pressAndRead(
  page: Page,
  index: number,
  box: { x: number; y: number; width: number; height: number },
): Promise<Probe[]> {
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  try {
    await afterFrames(page, 2);
    return await readState(page, index);
  } finally {
    await page.mouse.move(0, 0);
    await page.mouse.up();
  }
}

interface TapResult {
  /** UA blue found after the tap. */
  readonly failures: string[];
  /** Setup or tap steps that errored: the control was not really tested, so the test must fail on it. */
  readonly unverified: string[];
  /** The control was deliberately not tapped (disabled or not rendered): nothing to verify. */
  readonly skipped: boolean;
}

async function tapAndCheck(page: Page, index: number, label: string): Promise<TapResult> {
  const unverified = (why: string): TapResult => ({
    failures: [],
    unverified: [`${label} control #${index}: ${why}`],
    skipped: false,
  });
  const target = page.locator(CONTROLS).nth(index);
  // The handle is taken before the tap: the tap can open a sheet or navigate, detaching the element, and every
  // step after it has a short timeout so one odd control cannot burn the whole test.
  const handle = await target.elementHandle({ timeout: 2000 }).catch(() => null);
  if (!handle) return unverified('element handle not found');
  const ready = await handle
    .evaluate((el) => {
      if (el.matches(':disabled')) return null;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return null;
      const type = (el as HTMLInputElement).type ?? '';
      const name = `${el.tagName.toLowerCase()}[${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 24) ?? ''}]`;
      return { x: box.x + box.width / 2, y: box.y + box.height / 2, type, name };
    })
    .catch(() => undefined);
  if (ready === undefined) return unverified('could not read the control state');
  if (!ready) return { failures: [], unverified: [], skipped: true };
  // The element must be in the viewport for the tap to land; scrolling keeps the index walk deterministic.
  const scrolled = await handle
    .scrollIntoViewIfNeeded({ timeout: 2000 })
    .then(() => true)
    .catch(() => false);
  if (!scrolled) return unverified('could not scroll into view');
  const box = await handle.boundingBox().catch(() => null);
  if (!box) return unverified('no bounding box');
  // Pressed state first, on the live control: the tap that follows can open a sheet or navigate, and a press taken
  // after it would land on the backdrop or another element. The press is released outside the control, so no click.
  const pressed = await pressAndRead(page, index, box);
  const tapped = await page.touchscreen
    .tap(box.x + box.width / 2, box.y + box.height / 2)
    .then(() => true)
    .catch(() => false);
  if (!tapped) return unverified('tap failed');
  await afterFrames(page, 3);
  // Re-query the live DOM instead of keeping the handle: the tap can detach it (a sheet opens, a route changes).
  // What matters after the tap is the control at this index, its parent and whatever ended up focused.
  const found = await readState(page, index);
  return {
    failures: violations(
      [...pressed, ...found],
      `${label} tap ${ready.name}${ready.type ? `(${ready.type})` : ''}`,
    ),
    unverified: [],
    skipped: false,
  };
}

let identity: IdentityMock;
let tv: TvMock;

async function openTv(page: Page) {
  await page.goto('/tv');
  await expect.poll(() => sseUrls(page)).toEqual(['/api/v1/tv/events']);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.getByRole('button').first()).toBeVisible();
}

async function openPc(page: Page) {
  await page.goto('/pc');
  await expect(page.getByRole('heading', { level: 1, name: 'PC' })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: /Conectado|Sem/ })).toHaveText(
    'Conectado',
  );
}

/** Abre a rota; na home, espera a resposta de status do PC que libera o cartão do PC. */
async function gotoRoute(page: Page, path: string) {
  if (path !== '/') {
    await page.goto(path);
    return;
  }
  // A home só mostra o cartão do PC depois que /api/v1/pc/status responde: a espera começa antes do goto.
  await Promise.all([
    page.waitForResponse((res) => new URL(res.url()).pathname === '/api/v1/pc/status'),
    page.goto(path),
  ]);
}

/** A redirect would leave the audit passing on another screen (Home has headings and controls too). */
function expectRoute(page: Page, path: string) {
  // The static server answers a prerendered route with a trailing slash.
  const landed = new URL(page.url()).pathname.replace(/(?<=.)\/$/, '');
  expect(landed, 'audited route').toBe(path);
}

/** Screens that only need the identity mock: open the route and wait for the first heading. */
function openRoute(path: string) {
  return async (page: Page) => {
    await gotoRoute(page, path);
    await expect(page.getByRole('heading').first()).toBeVisible();
    expectRoute(page, path);
    await settle(page);
  };
}

const SURFACES = [
  { name: 'tv', open: openTv, path: '/tv' },
  { name: 'pc', open: openPc, path: '/pc' },
  { name: 'home', open: openRoute('/'), path: '/' },
  { name: 'settings', open: openRoute('/ajustes'), path: '/ajustes' },
] as const;

test.describe('no default blue highlight', () => {
  test.beforeEach(async ({ context, page }) => {
    identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    tv = await mockTvApi(context, identity);
    await mockPcApi(context, identity);
    await installFakeEventSource(page);
  });

  for (const surface of SURFACES) {
    test(`${surface.name}: global rules have no UA blue`, async ({ page }) => {
      await surface.open(page);
      await audit(page, surface.name);
      const root = await page.evaluate(() => {
        const cs = getComputedStyle(document.documentElement);
        return {
          accent: cs.accentColor,
          tap: getComputedStyle(document.body).getPropertyValue('-webkit-tap-highlight-color'),
        };
      });
      // `auto` makes checkboxes, radios, ranges and progress bars use the UA blue.
      expect(root.accent, 'accent-color on :root must be the brand accent, not auto').not.toBe(
        'auto',
      );
    });

    test(`${surface.name}: tapping every control shows no UA blue`, async ({ page }) => {
      test.setTimeout(480_000);
      await surface.open(page);
      const total = await audit(page, surface.name);
      const failures: string[] = [];
      const notTested: string[] = [];
      let tappedCount = 0;
      for (let index = 0; index < total; index++) {
        // Fresh load: the previous tap may have opened a sheet, toggled a setting or moved to another route.
        if (index > 0) {
          await gotoRoute(page, surface.path);
          if (surface.name === 'tv') {
            // Hundreds of reloads in one run: a slower machine needs more than the default 5 s for the stream to open.
            await expect
              .poll(() => sseUrls(page), { timeout: 20_000 })
              .toEqual(['/api/v1/tv/events']);
            await emitSse(page, 'tv.state', tv.state);
            await emitSse(page, 'tv.shortcuts', tv.shortcuts);
          }
          await expect(page.getByRole('heading').first()).toBeVisible();
          expectRoute(page, surface.path);
          await settle(page);
        }
        const result = await tapAndCheck(page, index, surface.name);
        failures.push(...result.failures);
        notTested.push(...result.unverified);
        if (!result.skipped && result.unverified.length === 0) tappedCount++;
      }
      expect(notTested, 'controls that could not be tapped').toEqual([]);
      expect(tappedCount, `${surface.name}: controls tapped`).toBeGreaterThan(5);
      expect(failures, 'UA blue after a tap').toEqual([]);
    });
  }

  test('settings: the audit fails when the route redirects elsewhere', async ({ page }) => {
    // `/sem-acesso` always redirects to Home, which has headings too.
    await expect(openRoute('/sem-acesso')(page)).rejects.toThrow(/sem-acesso/);
  });

  test('home: the Customize sheet controls show no UA blue', async ({ page }) => {
    await openRoute('/')(page);
    await page.getByRole('button', { name: 'Editar', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Personalizar' });
    await expect(sheet).toBeVisible();
    await settle(page);
    const inSheet = 'dialog button, dialog input';
    const total = await page.locator(inSheet).count();
    // Concluir, Voltar ao Padrão and, per module, two move buttons and a switch.
    expect(total).toBeGreaterThan(5);
    const failures = violations(await probeAll(page, inSheet), 'customize rest');
    // Keyboard walk: the move buttons are only on screen while they have focus.
    const focused = new Set<number>();
    for (let step = 0; step < total * 2 && focused.size < total; step++) {
      await page.keyboard.press('Tab');
      await afterFrames(page, 2);
      const index = await page.evaluate(
        (selector) =>
          Array.from(document.querySelectorAll(selector)).indexOf(document.activeElement!),
        inSheet,
      );
      if (index < 0) continue;
      focused.add(index);
      failures.push(
        ...violations(await probeAll(page, 'dialog :focus'), `customize focus #${index}`),
      );
    }
    // The first "up" and the last "down" are disabled.
    expect(focused.size, 'controls reached by keyboard').toBe(total - 2);
    // Press and release outside each switch and footer button: the pressed state, with no click.
    const pressable = sheet.locator('input, .done, .restore');
    for (let i = 0; i < (await pressable.count()); i++) {
      const control = pressable.nth(i);
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      expect(box, `control #${i} has a box`).not.toBeNull();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.down();
      await afterFrames(page, 2);
      failures.push(...violations(await probeAll(page, inSheet), `customize press #${i}`));
      await page.mouse.move(0, 0);
      await page.mouse.up();
    }
    expect(failures, 'UA blue in the Customize sheet').toEqual([]);
  });

  test('tv: power sheet with the schedule chips shows no UA blue', async ({ page }) => {
    tv.tvs = [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'TV',
        isDefault: true,
        agentSlug: 'pc-casa',
        kind: 'android',
        online: true,
        capabilities: ['tv.remote', 'tv.kind.android', 'tv.power.off.v1'],
      },
    ];
    await openTv(page);
    await page.getByRole('button', { name: 'Desligar a TV' }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Desligar a TV', exact: true });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Agendar desligamento' }).click();
    const chips = sheet.locator('.chip');
    await expect(chips).toHaveCount(5);
    await settle(page);
    const rest = violations(await probeAll(page, '[role="dialog"] button'), 'power sheet rest');
    expect(rest, 'sheet controls at rest').toEqual([]);
    // Press and release outside each chip: the pressed state of the controls that only exist while the sheet is open.
    const pressedFailures: string[] = [];
    for (let i = 0; i < 5; i++) {
      const chip = chips.nth(i);
      const box = await chip.boundingBox();
      expect(box, `chip #${i} has a box`).not.toBeNull();
      await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
      await page.mouse.down();
      await afterFrames(page, 2);
      const probes = await probeAll(page, `[role="dialog"] .chip:nth-of-type(${i + 1})`);
      pressedFailures.push(...violations(probes, `power sheet chip #${i} pressed`));
      await page.mouse.move(0, 0);
      await page.mouse.up();
    }
    expect(pressedFailures, 'UA blue while a chip is pressed').toEqual([]);
  });
});

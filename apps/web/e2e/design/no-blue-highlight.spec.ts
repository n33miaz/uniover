import { BrowserContext, Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { mockDevicesApi, storedAgent } from '../devices/devices-mock';
import { expect, test } from '../fixtures';
import { afterFrames, settle } from '../screens/screen-helpers';
import { mockPcApi } from '../pc/pc-mock';
import { mockShoppingApi } from '../shopping/shopping-mock';
import { mockSystemApi } from '../system/system-mock';
import { SEED_ROUTINE_IDS, seedTraining } from '../training/support/training-seed';
import { seedBenchHistory } from '../training/support/today-seed';
import {
  beginWorkout,
  concludeSet,
  installClock,
  openSessionMenu,
  openToday,
  stubDevice,
} from '../training/support/today-pages';
import { openTraining } from '../training/support/training-pages';
import { mockTrainingApi } from '../training/support/training-server';
import { emitSse, installFakeEventSource, mockTvApi, TvMock, waitForTvStream } from '../tv/tv-mock';

// Design rule (DESIGN.md 6.6, "Feedback de toque e foco"): no control may ever show the browser's default blue
// highlight, hover, focus ring or accent. The brand accent is green, so any blue-ish colour that shows up in a
// control's outline, background, border, shadow, accent-color or tap-highlight comes from a user-agent style.
// The spec taps the controls of each screen below (Chromium Pixel and WebKit iPhone emulation) and reads the computed
// styles right after the tap. On the screens added after tv, pc, home and settings, repeated controls that share every
// CSS selector input (list rows) are tapped once.
// Left out: `/videos/compartilhar` (it redirects at once, with nothing to tap) and the landing page.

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

async function audit(page: Page, label: string, min: number) {
  await settle(page);
  const rest = violations(await probeAll(page, CONTROLS), `${label} rest`);
  expect(rest, 'controls at rest').toEqual([]);

  const selection = await selectionColour(page);
  expect(blueIn(selection), `::selection background (${selection})`).toEqual([]);

  // Tap every enabled control, one at a time, and read its styles (and its ancestors') right away. A tap can open a
  // sheet or navigate, so the page is reopened for each one; `reopen` returns a page at the starting state.
  const total = await page.locator(CONTROLS).count();
  expect(total, `${label}: controls found`).toBeGreaterThanOrEqual(min);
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
  // Scrolling first waits for two frames with the same box, and a busy WebKit runner can take over 2 s to paint them.
  const scrolled = await handle
    .scrollIntoViewIfNeeded({ timeout: 10_000 })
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
  // Hundreds of reloads in one run: a slower machine needs more than the default 5 s for the stream to open.
  await waitForTvStream(page, tv, { timeout: 20_000 });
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

interface Surface {
  readonly name: string;
  /** The pathname the audit must still be on after opening. */
  readonly path: string;
  /** Extra API mocks, registered once per test. */
  readonly prepare?: (context: BrowserContext) => Promise<void>;
  readonly open: (page: Page) => Promise<void>;
  /** Fewest controls the screen must have, so an empty or broken screen cannot pass. */
  readonly min: number;
  /** Tap one of each distinct control instead of all of them (screens with long lists). */
  readonly sample?: boolean;
}

/**
 * A screen opened from a blank document (a link that differs only in its fragment would not load again), once
 * `data-screen-ready` or the given text shows that its content arrived.
 */
function screen(
  name: string,
  url: string | (() => string),
  options: Partial<Pick<Surface, 'path' | 'prepare' | 'min'>> & {
    signedOut?: boolean;
    /** Undoes what a tap changed in the mock, before the screen is loaded again. */
    reset?: () => void;
  } = {},
): Surface {
  const target = () => (typeof url === 'string' ? url : url());
  const path = options.path ?? target().replace(/[?#].*$/, '');
  return {
    name,
    path,
    prepare: options.prepare,
    min: options.min ?? 1,
    sample: true,
    open: async (page) => {
      identity.loggedIn = !options.signedOut;
      options.reset?.();
      await page.goto('about:blank');
      await page.goto(target());
      await expect(page.getByRole('heading').first()).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
      expectRoute(page, path);
      await settle(page);
    },
  };
}

const RESET_TOKEN = 'a'.repeat(43);
const QR_CODE = 'Qr1aaaaaaaaaaaaa';
let inviteToken = '';

const prepareDevices = async (context: BrowserContext) => {
  const devices = await mockDevicesApi(context, identity);
  devices.agents.push(storedAgent());
};
const prepareShopping = async (context: BrowserContext) => {
  await mockShoppingApi(context, identity);
};
const prepareTraining = async (context: BrowserContext) => {
  seedTraining(await mockTrainingApi(context));
};
const prepareSystem = async (context: BrowserContext) => {
  const system = await mockSystemApi(context, identity);
  system.computers.push({
    slug: 'pc-casa',
    name: 'PC de casa',
    platform: 'windows',
    online: true,
    revoked: false,
  });
  system.current = 'pc-casa';
  system.source = 'saved';
};

const SURFACES: readonly Surface[] = [
  { name: 'tv', open: openTv, path: '/tv', min: 6 },
  { name: 'pc', open: openPc, path: '/pc', min: 6 },
  {
    name: 'home',
    // A tap on the bar is remembered, and the next load would open on another card, with other controls.
    prepare: (context) =>
      context.addInitScript(() => {
        for (const key of Object.keys(localStorage)) {
          if (key.startsWith('uniover.home.card.v1.')) localStorage.removeItem(key);
        }
      }),
    open: openRoute('/'),
    path: '/',
    min: 6,
  },
  { name: 'settings', open: openRoute('/ajustes'), path: '/ajustes', min: 6 },
  screen('devices', '/ajustes/dispositivos', { prepare: prepareDevices }),
  screen('system', '/ajustes/sistema', { prepare: prepareSystem }),
  screen('credits', '/ajustes/sobre/creditos', { prepare: prepareTraining }),
  screen('shopping', '/compras', { prepare: prepareShopping }),
  screen('shopping list', '/compras/lista', { prepare: prepareShopping }),
  screen('shopping market', '/compras/mercado', { prepare: prepareShopping }),
  screen('shopping history', '/compras/historico', { prepare: prepareShopping }),
  screen('shopping details', '/compras/detalhes', { prepare: prepareShopping }),
  screen('training today', '/treino', { prepare: prepareTraining }),
  screen('training exercises', '/treino/exercicios', { prepare: prepareTraining }),
  screen('training routines', '/treino/rotinas', { prepare: prepareTraining }),
  screen('training progress', '/treino/progresso', { prepare: prepareTraining }),
  screen('training food', '/treino/alimentacao', { prepare: prepareTraining }),
  screen('training body', '/treino/corpo', { prepare: prepareTraining }),
  screen('videos', '/videos'),
  screen('install', '/conectar', { signedOut: true, prepare: prepareDevices }),
  screen('sign-in', '/entrar', { signedOut: true }),
  screen('password recovery', '/recuperar-senha', { signedOut: true }),
  screen('password reset', `/redefinir-senha#token=${RESET_TOKEN}`, { signedOut: true }),
  screen('invite', () => `/convite#${inviteToken}`, {
    signedOut: true,
    path: '/convite',
    prepare: async () => {
      inviteToken = identity.seedInvite().token;
    },
  }),
  screen('welcome', '/boas-vindas', {
    reset: () => {
      identity.owner.confirmed = false;
    },
  }),
  screen('qr approval', `/entrar/qr?codigo=${QR_CODE}`, {
    reset: () => {
      // Confirming or cancelling uses the request up.
      identity.qr.requests.splice(0, identity.qr.requests.length, {
        code: QR_CODE,
        secret: 'qr-secret',
        userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        status: 'pending',
      });
    },
  }),
  screen('shopping invite', '/compras/convite#convite-desconhecido-000000000', {
    prepare: prepareShopping,
  }),
];

/**
 * Indexes of the controls to tap: one per distinct set of CSS selector inputs (tag, classes, state attributes and the
 * same of two ancestors). The rest of a list is styled by the same rules and was already read at rest.
 */
async function distinctControls(page: Page): Promise<number[]> {
  return page.locator(CONTROLS).evaluateAll((elements) => {
    const attrs = ['type', 'role', 'aria-pressed', 'aria-checked', 'aria-selected', 'aria-current'];
    const own = (el: Element | null) =>
      el
        ? [el.tagName, el.getAttribute('class'), ...attrs.map((a) => el.getAttribute(a))].join('|')
        : '';
    const first = new Map<string, number>();
    elements.forEach((el, index) => {
      const key = [el, el.parentElement, el.parentElement?.parentElement ?? null]
        .map(own)
        .concat(String(el.matches(':disabled')))
        .join('>');
      if (!first.has(key)) first.set(key, index);
    });
    return [...first.values()];
  });
}

test.describe('no default blue highlight', () => {
  test.beforeEach(async ({ context, page }) => {
    identity = await mockIdentityApi(context);
    identity.loggedIn = true;
    tv = await mockTvApi(context, identity);
    await mockPcApi(context, identity);
    await installFakeEventSource(page);
  });

  for (const surface of SURFACES) {
    test(`${surface.name}: global rules have no UA blue`, async ({ context, page }) => {
      await surface.prepare?.(context);
      await surface.open(page);
      await audit(page, surface.name, surface.min);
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

    test(`${surface.name}: tapping every control shows no UA blue`, async ({ context, page }) => {
      test.setTimeout(480_000);
      await surface.prepare?.(context);
      await surface.open(page);
      const total = await audit(page, surface.name, surface.min);
      const targets = surface.sample ? await distinctControls(page) : [...Array(total).keys()];
      const failures: string[] = [];
      const notTested: string[] = [];
      let tappedCount = 0;
      for (const [position, index] of targets.entries()) {
        // Fresh load: the previous tap may have opened a sheet, toggled a setting or moved to another route.
        if (position > 0) await surface.open(page);
        const result = await tapAndCheck(page, index, surface.name);
        failures.push(...result.failures);
        notTested.push(...result.unverified);
        if (!result.skipped && result.unverified.length === 0) tappedCount++;
      }
      expect(notTested, 'controls that could not be tapped').toEqual([]);
      expect(tappedCount, `${surface.name}: controls tapped`).toBeGreaterThanOrEqual(
        Math.min(surface.min, targets.length),
      );
      expect(failures, 'UA blue after a tap').toEqual([]);
    });
  }

  test('settings: the audit fails when the route redirects elsewhere', async ({ page }) => {
    // `/sem-acesso` always redirects to Home, which has headings too.
    await expect(openRoute('/sem-acesso')(page)).rejects.toThrow(/sem-acesso/);
  });

  test('home: the Customize sheet controls show no UA blue', async ({ page }) => {
    // Every control is reached by keyboard and then pressed: WebKit can take most of the default limit for that.
    test.slow();
    await openRoute('/')(page);
    await page.getByRole('button', { name: 'Ordenar', exact: true }).click();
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
    // Off: the first "up" and the last "down" of each group, and the restore button while nothing was changed.
    const off = await page.locator('dialog button:disabled').count();
    expect(off).toBeGreaterThanOrEqual(3);
    expect(focused.size, 'controls reached by keyboard').toBe(total - off);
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

  // The checkboxes and radios that only exist after a sheet opens or a form is filled, so the screen list above never
  // reads them. Native ones and `.ui-switch` ones are both here.
  const TOGGLES = 'input[type="checkbox"], input[type="radio"]';
  const importAssessment = async (page: Page) => {
    await openTraining(page, '/treino/corpo/avaliacoes/importar');
    const assessment = {
      assessedOn: '2026-04-05',
      origin: 'Synthetic clinic',
      measurements: [{ type: 'chest', reportedValue: 98, unit: 'cm', kind: 'measured' }],
    };
    await page.locator('#assessment-file').setInputFiles({
      name: 'assessment.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ exportType: 'physical-assessment', assessment })),
    });
    await expect(page.locator('.candidate').first()).toBeVisible();
  };
  const toggleScreens: readonly {
    name: string;
    open: (page: Page) => Promise<void>;
  }[] = [
    {
      name: 'measurements sheet',
      open: async (page) => {
        await openTraining(page, '/treino/corpo');
        await page.getByRole('button', { name: /^Medidas\b/ }).click();
        await expect(page.getByRole('dialog').locator(TOGGLES).first()).toBeVisible();
      },
    },
    {
      name: 'profile sheet',
      open: async (page) => {
        await openTraining(page, '/treino/corpo');
        await page.getByRole('button', { name: 'Registros', exact: true }).click();
        const section = page.locator('app-body-section').nth(1);
        await section.getByRole('button', { name: 'Preencher Perfil' }).click();
        await expect(page.getByRole('dialog').locator(TOGGLES).first()).toBeVisible();
      },
    },
    {
      name: 'exercise form',
      open: async (page) => {
        await openTraining(page, '/treino/exercicios/novo');
        await expect(page.locator(TOGGLES).first()).toBeVisible();
      },
    },
    {
      name: 'routine editor',
      open: async (page) => {
        await openTraining(page, `/treino/rotinas/${SEED_ROUTINE_IDS.a}`);
        await expect(page.locator(TOGGLES).first()).toBeAttached();
      },
    },
    {
      name: 'session menu sheet',
      open: async (page) => {
        // The switch of the lit screen only stays on when the device grants the lock, which a headless browser may refuse.
        await stubDevice(page, { wakeLock: true });
        await openToday(page);
        await beginWorkout(page);
        await page.getByRole('button', { name: 'Voltar' }).first().click();
        await openSessionMenu(page);
        await expect(page.getByRole('dialog').locator(TOGGLES).first()).toBeVisible();
      },
    },
    {
      name: 'set edit sheet',
      open: async (page) => {
        await installClock(page);
        await openToday(page);
        await beginWorkout(page);
        await concludeSet(page);
        await page.locator('.done .ui-row').first().click();
        await expect(page.getByRole('dialog').locator(TOGGLES).first()).toBeVisible();
      },
    },
    { name: 'assessment import', open: importAssessment },
    {
      name: 'assessment transfer',
      open: async (page) => {
        await importAssessment(page);
        for (const box of await page.locator('.candidate input[type="checkbox"]').all())
          await box.check();
        await page.getByRole('button', { name: /^(Salvar|Importar|Confirmar)/ }).click();
        await page.getByRole('button', { name: /Levar Medidas ao Corpo/ }).click();
        await expect(page.locator('.transfer-option input').first()).toBeVisible();
      },
    },
  ];

  for (const theme of ['light', 'dark'] as const) {
    for (const screenWithToggles of toggleScreens) {
      test(`training ${screenWithToggles.name}: checkboxes and radios use the brand accent (${theme})`, async ({
        context,
        page,
      }) => {
        const server = await mockTrainingApi(context);
        seedTraining(server);
        seedBenchHistory(server);
        await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' });
        await screenWithToggles.open(page);
        await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
        await settle(page);

        // The brand token of this theme, resolved by the browser to the same form as a computed accent-color.
        const brand = await page.evaluate(() => {
          const probe = document.createElement('span');
          probe.style.color = 'var(--a-accent)';
          document.body.append(probe);
          const colour = getComputedStyle(probe).color;
          probe.remove();
          return colour;
        });
        const sheet = page.getByRole('dialog');
        const scope = (await sheet.count()) > 0 ? sheet : page.locator('body');
        const toggles = scope.locator(TOGGLES).filter({ visible: true });
        const total = await toggles.count();
        expect(total, 'checkboxes and radios found').toBeGreaterThan(0);
        const failures: string[] = [];
        for (let i = 0; i < total; i++) {
          const control = toggles.nth(i);
          const read = async (phase: string) => {
            const probes: Probe[] = await control.evaluate(
              (el, props) => {
                const cs = getComputedStyle(el);
                const styles: Record<string, string> = { 'outline-style': cs.outlineStyle };
                for (const prop of props) styles[prop] = cs.getPropertyValue(prop);
                if (cs.outlineStyle === 'none' || cs.outlineWidth === '0px')
                  styles['outline-color'] = 'transparent';
                return [{ who: `${(el as HTMLInputElement).type} ${el.className}`, styles }];
              },
              [...PROPERTIES],
            );
            failures.push(...violations(probes, `#${i} ${phase}`));
            expect(probes[0].styles['accent-color'], `#${i} ${phase}: accent-color`).toBe(brand);
          };
          await control.scrollIntoViewIfNeeded();
          await read('rest');
          if (await control.isDisabled()) continue;
          const box = await control.boundingBox();
          expect(box, `control #${i} has a box`).not.toBeNull();
          await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
          await page.mouse.down();
          await afterFrames(page, 2);
          await read('pressed');
          await page.mouse.move(0, 0);
          await page.mouse.up();
          await control.check();
          await expect(control).toBeChecked();
          await read('checked');
          await page.keyboard.press('Shift');
          await control.focus();
          await read('focused');
        }
        expect(failures, 'UA blue on a checkbox or radio').toEqual([]);
      });
    }
  }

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
    await sheet.getByRole('button', { name: 'Agendar Desligamento' }).click();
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

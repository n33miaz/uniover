import { join } from 'node:path';
import { BrowserContext, Locator, Page } from '@playwright/test';
import { IdentityMock, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle } from '../screens/screen-helpers';
import { TV_LIST_URL } from '../tv-list-url';
import { TvMock, installFakeEventSource, mockTvApi } from './tv-mock';

// The API is played by routes of Playwright, which do not see what goes through the service worker.
test.use({ serviceWorkers: 'block' });

/** Folder for the pictures of each state; without it none is taken. */
const SHOTS = process.env['TV_PC_ACCESS_SHOTS'];

/** A Samsung TV without a PC, and the one the PC drives. */
const SALA = {
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Sala',
  isDefault: false,
  agentSlug: null,
  kind: 'samsung',
  online: false,
  capabilities: [],
  isOwner: true,
  appOnly: true,
};
const QUARTO = {
  ...SALA,
  id: '44444444-4444-4444-8444-444444444444',
  name: 'Quarto',
  appOnly: false,
  agentSlug: 'pc-sala',
  online: true,
};
const PC = { slug: 'pc-sala', name: 'Notebook da Sala', online: true };
const OFFER = {
  agentId: 'pc-sala',
  tvId: 'nearby-sala',
  transferId: '00000000-0000-4000-8000-000000000001',
  publicKey: 'chave-publica-inventada',
};
const SEALED = 'c2VhbGVk'.repeat(20);
const ENTRY = 'Usar Também pelo PC';
const TYPE = 'Digitar Código';
const nearby = (id: string, name: string, controlled = false) => ({
  id,
  kind: 'samsung',
  name,
  controlled,
});

let identity: IdentityMock;
let tv: TvMock;
let listed: object[];
let pcs: object[];
/** What the API answers to each route; `null` loses the answer. */
let begin: () => object | null;
let put: () => object | null;
let begins: unknown[];
let puts: unknown[];
let lists: number;
let logged: string[];

/** The app of the phone: `window.appAnswer` is the code it rejects with, or nothing when the person types the right one. */
async function installApp(context: BrowserContext, version = 3) {
  await context.addInitScript(
    ({ account, tvId, sealed, version }) => {
      const key = `uniover.tv.phone.${account}`;
      if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ n1: tvId }));
      const status = {
        reachable: true,
        needsPairing: false,
        needsPermission: false,
        power: 'on',
        app: null,
        volume: 22,
      };
      const given: object[] = [];
      const UniOverTv = {
        info: async () => ({
          version,
          needsPermission: false,
          families: [{ id: 'samsung', features: ['key', 'text', 'launch', 'powerOff', 'wake'] }],
        }),
        list: async () => ({ tvs: [{ ...status, id: 'n1', family: 'samsung', name: 'Sala' }] }),
        wake: async () => status,
        key: async () => ({}),
        forget: async () => ({}),
        addListener: () => ({ remove: () => undefined }),
        ...(version >= 3 && {
          givePermission: async (options: object) => {
            given.push(options);
            const { appAnswer } = window as { appAnswer?: string };
            if (appAnswer === 'wait') await new Promise(() => undefined);
            if (appAnswer) throw Object.assign(new Error(appAnswer), { code: appAnswer });
            return { sealed };
          },
        }),
      };
      Object.assign(window, { given, Capacitor: { Plugins: { UniOverTv } } });
    },
    { account: OWNER_ID, tvId: SALA.id, sealed: SEALED, version },
  );
}

test.beforeEach(async ({ context, page }) => {
  test.skip(test.info().project.name !== 's23-fe', 'the app is an Android WebView');
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  // The search and the switch are the ones of the mock; the list is the one below.
  tv.tvs = [];
  listed = [SALA, QUARTO];
  pcs = [PC];
  begin = () => ({ status: 'ok', ...OFFER });
  put = () => ({ status: 'ok' });
  begins = [];
  puts = [];
  lists = 0;
  logged = [];
  page.on('console', (message) => logged.push(message.text()));
  await context.route(TV_LIST_URL, (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    lists++;
    return route.fulfill({ json: { items: listed } });
  });
  await context.route(/\/api\/v1\/tv\/config\/agent$/, (route) =>
    route.fulfill({ json: { agents: pcs } }),
  );
  await context.route(/\/api\/v1\/tv\/tvs\/[^/]+\/phone-access(\/put)?$/, (route) => {
    const sends = route.request().url().endsWith('/put');
    (sends ? puts : begins).push(route.request().postDataJSON());
    const answer = sends ? put() : begin();
    return answer ? route.fulfill({ json: answer }) : route.abort();
  });
  await context.addInitScript(
    ({ key, value }) => {
      if (!localStorage.getItem(key)) localStorage.setItem(key, value);
    },
    {
      key: `uniover.tv.selected.${OWNER_ID}`,
      value: JSON.stringify({ id: SALA.id, isDefault: false, appOnly: true }),
    },
  );
  await installFakeEventSource(page);
  identity.loggedIn = true;
});

const sheet = (page: Page) => page.getByRole('dialog', { name: ENTRY });
const line = (page: Page) => page.locator('.tv-notice.shown');
const step = (page: Page, name: string) =>
  expect(sheet(page).getByRole('heading', { level: 3, name })).toBeVisible();
const tap = (page: Page, name: string) =>
  sheet(page).getByRole('button', { name, exact: true }).click();
const given = (page: Page) => page.evaluate(() => (window as unknown as { given: object[] }).given);
const appSays = (page: Page, code: string | null) =>
  page.evaluate((appAnswer) => Object.assign(window, { appAnswer }), code);

/** The PC drives the TV `Quarto` until it is asked for another one. */
function onQuarto() {
  tv.nearby[PC.slug] = {
    status: 'ok',
    items: [nearby('nearby-quarto', 'Samsung 1', true), nearby('nearby-sala', 'Samsung 2')],
  };
  const drives = (id: string) =>
    tv.nearby[PC.slug].items.some((item) => item['id'] === id && item['controlled']);
  begin = () =>
    drives('nearby-sala') ? { status: 'ok', ...OFFER } : { status: 'tv_not_selected' };
  return drives;
}

async function openFromLine(page: Page) {
  await page.goto('/tv');
  await expect(line(page)).toContainText(ENTRY);
  await line(page).getByRole('button', { name: 'Ver' }).click();
}

test('the whole path gives the permission once and leaves no trace', async ({ context, page }) => {
  await installApp(context);
  await page.goto('/tv');
  await expect(line(page)).toContainText(ENTRY);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await page.getByRole('button', { name: ENTRY, exact: true }).click();
  await step(page, 'Veja o Código no PC');
  await expect(sheet(page)).toContainText('O código está na tela do PC Notebook da Sala.');
  await expectNoA11yViolations(page);
  const before = lists;
  await tap(page, TYPE);
  await step(page, 'O PC Já Pode Usar');
  expect(begins).toEqual([{ agentSlug: PC.slug }]);
  expect(await given(page)).toEqual([{ id: 'n1', ...OFFER }]);
  expect(puts).toEqual([{ transferId: OFFER.transferId, sealed: SEALED }]);
  await expect.poll(() => lists).toBeGreaterThan(before);
  const kept = await page.evaluate(() =>
    JSON.stringify([
      { ...localStorage },
      { ...sessionStorage },
      location.href,
      document.body.outerHTML,
    ]),
  );
  for (const secret of [OFFER.publicKey, OFFER.transferId, SEALED]) {
    expect(kept).not.toContain(secret);
    expect(logged.join('\n')).not.toContain(secret);
  }
  await tap(page, 'Pronto');
  await expect(sheet(page)).toHaveCount(0);
  await expect(line(page)).toHaveCount(0);
});

test.describe('a PC that takes the permission', () => {
  const CODE = 'Digite o Código';
  const ready = { ...PC, takesPermission: true };

  test('shows its code by itself, and one tap leads to the end', async ({ context, page }) => {
    pcs = [ready];
    await installApp(context);
    await page.goto('/tv');
    await expect(line(page)).toContainText(CODE);
    await expect(line(page)).toContainText('Digite o código que está no PC Notebook da Sala.');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(begins).toEqual([{ agentSlug: PC.slug }]);
    expect(puts).toEqual([]);
    await line(page).getByRole('button', { name: 'Digitar' }).click();
    await step(page, 'O PC Já Pode Usar');
    expect(begins).toHaveLength(1);
    expect(await given(page)).toEqual([{ id: 'n1', ...OFFER }]);
    expect(puts).toEqual([{ transferId: OFFER.transferId, sealed: SEALED }]);
    await tap(page, 'Pronto');
    await expect(sheet(page)).toHaveCount(0);
    await expect(line(page)).toHaveCount(0);
  });

  for (const { why, pc } of [
    { why: 'is off', pc: { ...ready, online: false } },
    { why: 'needs an update', pc: PC },
    { why: 'is of another person', pc: { ...ready, shared: true, inUse: false } },
    { why: 'is on another TV', pc: { ...ready, tvId: QUARTO.id } },
  ]) {
    test(`is not asked when it ${why}`, async ({ context, page }) => {
      pcs = [pc];
      await installApp(context);
      const read = page.waitForResponse(/\/api\/v1\/tv\/config\/agent$/);
      await page.goto('/tv');
      await read;
      await settle(page);
      await expect(page.getByText(CODE)).toHaveCount(0);
      expect([begins, puts, await given(page)]).toEqual([[], [], []]);
    });
  }

  for (const colorScheme of ['light', 'dark'] as const) {
    test(`the line and its window fit every width in ${colorScheme}`, async ({ context, page }) => {
      test.slow();
      pcs = [ready];
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await installApp(context);
      await page.goto('/tv');
      await expect(line(page)).toContainText(CODE);
      const fits = async (name: string, button: Locator) => {
        for (const width of [360, 768, 1280]) {
          await page.setViewportSize({ width, height: 800 });
          await settle(page);
          await expectNoHorizontalScroll(page);
          await expectNoA11yViolations(page);
          await expect(button).toBeInViewport({ ratio: 1 });
          if (SHOTS) await screenshot(page, join(SHOTS, `${name}-${width}-${colorScheme}.png`));
        }
      };
      const type = line(page).getByRole('button', { name: 'Digitar' });
      await fits('alone-line', type);
      await appSays(page, 'wait');
      await type.click();
      await step(page, CODE);
      await fits('alone-window', sheet(page).locator('.footer button').first());
      expect([begins.length, puts.length]).toEqual([1, 0]);
    });
  }
});

test('an older app shows nothing new', async ({ context, page }) => {
  await installApp(context, 2);
  await page.goto('/tv');
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Personalizar', exact: true })).toBeVisible();
  await expect(page.getByText(ENTRY)).toHaveCount(0);
});

test('the PC leaves another TV only after the person says so', async ({ context, page }) => {
  const drives = onQuarto();
  await installApp(context);
  await openFromLine(page);
  await step(page, 'Trocar a TV do PC?');
  await expect(sheet(page)).toContainText(
    'O PC Notebook da Sala vai deixar a TV Quarto e passar para esta.',
  );
  expect(drives('nearby-quarto')).toBe(true);
  await tap(page, 'Trocar a TV');
  await step(page, 'Veja o Código no PC');
  await tap(page, TYPE);
  await step(page, 'O PC Já Pode Usar');
  expect(drives('nearby-sala')).toBe(true);
  expect([begins.length, puts.length]).toEqual([2, 1]);
});

test('a TV that refuses the PC puts it back on the TV it had', async ({ context, page }) => {
  const drives = onQuarto();
  put = () => ({ status: 'phone_permission_refused' });
  await installApp(context);
  await openFromLine(page);
  await tap(page, 'Trocar a TV');
  await tap(page, TYPE);
  await step(page, 'A TV Não Aceitou o PC');
  await expect(sheet(page)).toContainText('Este celular continua controlando a TV.');
  expect(drives('nearby-quarto')).toBe(true);
  expect(puts).toHaveLength(1);
});

test('a lost answer is never sent again, and the next try tells the truth', async ({
  context,
  page,
}) => {
  put = () => null;
  await installApp(context);
  await openFromLine(page);
  await tap(page, TYPE);
  await step(page, 'A Resposta Se Perdeu');
  expect([begins.length, puts.length]).toEqual([1, 1]);
  begin = () => ({ status: 'already_allowed' });
  await tap(page, 'Tentar de Novo');
  await step(page, 'O PC Já Controla a TV');
  expect([begins.length, puts.length]).toEqual([2, 1]);
});

/** Each state, by what is answered and tapped; `null` never answers. */
const BEGINS: Readonly<Record<string, string>> = {
  already_allowed: 'O PC Já Controla a TV',
  busy: 'O PC Está Ocupado',
  no_screen: 'Desbloqueie o PC',
  drop_pending: 'Espere o PC Terminar',
  offline: 'O PC Não Respondeu',
  unsupported: 'Atualize o PC',
  failed: 'Não Deu Certo',
};
const PUTS: Readonly<Record<string, string>> = {
  ok: 'O PC Já Pode Usar',
  busy: 'O PC Está Ocupado',
  expired: 'O Código Venceu',
  sealed_invalid: 'O PC Não Abriu o Envio',
  tv_unreachable: 'A TV Não Respondeu',
  tv_standby: 'A TV Está Desligada',
  phone_permission_refused: 'A TV Não Aceitou o PC',
  offline: 'O PC Saiu da Internet',
  failed: 'Não Deu Certo',
  unknown: 'A Resposta Se Perdeu',
};
const APP: Readonly<Record<string, string>> = {
  wait: 'Digite o Código',
  invalid: 'O App Recusou o Pedido',
  unknown_tv: 'A TV Saiu do Celular',
  unsupported: 'Só com TV Samsung',
  not_paired: 'Pareie o Celular Antes',
  no_identity: 'Use o Controle Antes',
  code_refused: 'O Código Não Conferiu',
  cancelled: 'Falta o Código',
  hidden: 'O App Saiu da Tela',
  origin: 'Abra o App de Novo',
  failed: 'Não Deu Certo',
};

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [320, 390]) {
    test(`every state fits at ${width}px in ${colorScheme}`, async ({ context, page }) => {
      test.slow();
      await page.setViewportSize({ width, height: width === 320 ? 568 : 844 });
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await installApp(context);
      await page.goto('/tv');
      await expect(line(page)).toContainText(ENTRY);

      const picture = async (name: string) => {
        if (!SHOTS) return;
        await settle(page);
        await screenshot(page, join(SHOTS, `${width}-${colorScheme}-${name}.png`));
      };
      /** One line for each button, 44 px to touch, and nothing out of the screen. */
      const fits = async (name: string) => {
        await expectNoHorizontalScroll(page);
        const buttons = await sheet(page)
          .locator('.footer button')
          .evaluateAll((all) =>
            all.map((button) => {
              const text = document.createRange();
              text.selectNodeContents(button);
              const tops = [...text.getClientRects()].map((rect) => Math.round(rect.top));
              const { height, bottom } = button.getBoundingClientRect();
              return { lines: new Set(tops).size, tall: height >= 44, seen: bottom <= innerHeight };
            }),
          );
        expect(buttons.length, name).toBeGreaterThan(0);
        for (const button of buttons) {
          expect(button, name).toEqual({ lines: 1, tall: true, seen: true });
        }
        await picture(name);
      };
      const open = async () => {
        await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
        await page.getByRole('button', { name: ENTRY, exact: true }).click();
      };
      const close = async () => {
        await page.keyboard.press('Escape');
        await expect(sheet(page)).toHaveCount(0);
      };

      await expectNoHorizontalScroll(page);
      await picture('line');
      await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
      await expect(page.getByRole('button', { name: ENTRY, exact: true })).toBeVisible();
      const title = page.locator('.ui-row-title', { hasText: ENTRY });
      const { height, lineHeight, wide, room } = await title.evaluate((element) => ({
        height: element.getBoundingClientRect().height,
        lineHeight: parseFloat(getComputedStyle(element).lineHeight),
        wide: element.scrollWidth > element.clientWidth,
        room: element.clientWidth / parseFloat(getComputedStyle(element).fontSize),
      }));
      expect(height).toBeLessThan(lineHeight * 1.5);
      expect(wide).toBe(false);
      // The font is the system's: this label takes 12.4 em in DejaVu Sans Bold, a wide one.
      expect(room).toBeGreaterThanOrEqual(12.4);
      await picture('menu');
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog')).toHaveCount(0);

      for (const [code, title] of Object.entries(APP)) {
        await open();
        await step(page, 'Veja o Código no PC');
        if (code === 'invalid') await fits('code');
        await appSays(page, code);
        await tap(page, TYPE);
        await step(page, title);
        await fits(`app-${code}`);
        if (code === 'wait') {
          // Only the app ends its window: the page starts over.
          await page.reload();
          await expect(line(page)).toContainText(ENTRY);
        } else await close();
      }
      await appSays(page, null);
      for (const [status, title] of Object.entries(PUTS)) {
        put = () => ({ status });
        await open();
        await tap(page, TYPE);
        await step(page, title);
        await fits(`put-${status}`);
        await close();
      }
      for (const [status, title] of Object.entries(BEGINS)) {
        begin = () => ({ status });
        await open();
        await step(page, title);
        await fits(`begin-${status}`);
        await close();
      }

      // The PC on another TV.
      onQuarto();
      await open();
      await step(page, 'Trocar a TV do PC?');
      await fits('move');
      await close();
      tv.nearby[PC.slug].items.push(nearby('nearby-cozinha', 'Samsung 3'));
      await open();
      await step(page, 'Qual É a TV?');
      await fits('which');
      await close();
      tv.nearby[PC.slug].items = [nearby('nearby-sala', 'Samsung 2')];
      await open();
      await step(page, 'Ligue a Outra TV');
      await fits('move-held');
      await close();
      tv.nearby[PC.slug].items = [];
      await open();
      await step(page, 'O PC Não Achou a TV');
      await fits('move-absent');
      await close();

      // It took this TV, and does not go back.
      onQuarto();
      put = () => ({ status: 'phone_permission_refused' });
      await open();
      await tap(page, 'Trocar a TV');
      await step(page, 'Veja o Código no PC');
      tv.nearby[PC.slug].items = tv.nearby[PC.slug].items.filter(
        (item) => item['id'] !== 'nearby-quarto',
      );
      await tap(page, TYPE);
      await step(page, 'A TV Não Aceitou o PC');
      await expect(sheet(page)).toContainText('não voltou para a TV Quarto.');
      await fits('stuck');
      await close();

      pcs = [PC, { slug: 'pc-quarto', name: 'Computador do Quarto', online: true }];
      await page.reload();
      await open();
      await step(page, 'Qual PC?');
      await fits('choose');
    });
  }
}

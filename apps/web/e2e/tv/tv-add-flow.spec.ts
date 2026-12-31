import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { MockTv, TvMock, installFakeEventSource, mockTvApi, sseUrls } from './tv-mock';

const CASA: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Casa',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb'],
};
const QUARTO: MockTv = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Quarto',
  isDefault: false,
  agentSlug: 'pc-quarto',
  kind: 'samsung',
  online: true,
  capabilities: ['tv.remote', 'tv.kind.samsung'],
};

/** Os PCs pareados, como `GET /config` traz em `agents`: o da sala ainda não tem TV. */
const AGENTS = [
  { slug: 'pc-escritorio', name: 'pc-do-escritorio', online: false },
  { slug: 'pc-sala', name: 'pc-da-sala', online: true },
  { slug: 'pc-casa', name: 'pc-de-casa', online: true },
];
const SAMSUNG = { id: 'n1', kind: 'samsung', name: 'Samsung UN50', controlled: true };
const NEIGHBOR = { id: 'n2', kind: 'android', name: 'TCL S65', controlled: false };
const ANDROID = { id: 'n3', kind: 'android', name: 'TCL C7', controlled: true };

// O Playwright não intercepta o que passa pelo service worker (no WebKit ele assume a página logo depois de abrir).
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  identity.loggedIn = true;
  // A passkey já confirmada há pouco: criar a TV não abre a confirmação.
  identity.stepUpValid = true;
  tv.tvs = [CASA, QUARTO].map((item) => ({ ...item }));
  await context.route('**/api/v1/tv/config', (route) =>
    route.request().method() === 'GET'
      ? route.fulfill({ status: 200, json: { agents: AGENTS } })
      : route.fallback(),
  );
});

const switcherButton = (page: Page) => page.locator('.tv > header.head h1 button');
const switchDialog = (page: Page) => page.getByRole('dialog', { name: 'Escolher a TV' });
const addDialog = (page: Page) => page.getByRole('dialog', { name: 'Conectar nova TV' });
const created = () => tv.tvs?.find((item) => item.agentSlug === 'pc-sala');

async function openAdd(page: Page) {
  await page.goto('/tv');
  await expect.poll(() => sseUrls(page).then((urls) => urls.length)).toBeGreaterThan(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Casa' })).toBeVisible();
  await settle(page);
  await switcherButton(page).click();
  await expect(switchDialog(page)).toBeVisible();
  // Conta os modais abertos a cada mudança: a folha de trocar sai antes de o passo a passo abrir.
  await page.evaluate(() => {
    const count = () => document.querySelectorAll('dialog[open]').length;
    const box = document.body as HTMLElement & { maxOpenDialogs?: number };
    box.maxOpenDialogs = count();
    new MutationObserver(() => {
      box.maxOpenDialogs = Math.max(box.maxOpenDialogs ?? 0, count());
    }).observe(document.body, { subtree: true, childList: true, attributeFilter: ['open'] });
  });
  await switchDialog(page).getByRole('button', { name: 'Conectar', exact: true }).click();
  await expect(switchDialog(page)).toBeHidden();
  await expect(addDialog(page)).toBeVisible();
  const maxOpen = await page.evaluate(
    () => (document.body as HTMLElement & { maxOpenDialogs?: number }).maxOpenDialogs,
  );
  expect(maxOpen).toBe(1);
}

const card = (page: Page, name: string) =>
  addDialog(page).getByRole('list', { name: 'TVs encontradas' }).getByRole('button', { name });
const way = (page: Page) => addDialog(page).getByRole('button', { name: /^Procurar por:/ });

async function expectSound(page: Page) {
  await settle(page);
  await expectNoHorizontalScroll(page);
  expect(await smallTargets(page)).toEqual([]);
  await expectNoA11yViolations(page);
}

test('connects a new Samsung from the remote and switches to it', async ({ page }) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [SAMSUNG, NEIGHBOR] };
  await openAdd(page);
  const dialog = addDialog(page);

  // Abre já procurando, pelo primeiro PC ligado e sem TV: nenhum toque antes de escolher a TV.
  await expect(dialog.getByRole('heading', { name: 'Toque na sua TV' })).toBeFocused();
  await expect(dialog).toContainText('Passo 1 de 3');
  await expect(way(page)).toContainText('pc-da-sala');
  await expect(card(page, 'TCL S65')).toBeEnabled();
  await expectSound(page);
  await card(page, 'Samsung UN50').click();

  await expect(dialog.getByRole('heading', { name: 'Aceite na TV' })).toBeVisible();
  await expect(dialog).toContainText('Passo 2 de 3');
  const confirm = dialog.getByRole('button', { name: 'Já aceitei' });
  await expect(confirm).toBeVisible();
  expect(tv.requests.filter((r) => r.method === 'POST' && r.path === '/tvs')).toEqual([
    expect.objectContaining({ body: { agentSlug: 'pc-sala', name: 'Samsung UN50' } }),
  ]);
  expect(
    tv.requests.filter((r) => r.method === 'POST' && r.path === '/permission/request'),
  ).toEqual([expect.objectContaining({ tvId: created()?.id })]);
  await expectSound(page);

  await confirm.click();
  await expect(dialog.getByRole('heading', { name: 'TV conectada' })).toBeFocused();
  await expect(dialog).toContainText('Passo 3 de 3');
  await dialog.getByRole('button', { name: 'Sala', exact: true }).click();
  await expect(dialog.getByLabel('Nome da TV')).toHaveValue('Sala');
  await expectSound(page);
  await dialog.getByRole('button', { name: 'Abrir o controle' }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByRole('heading', { level: 1, name: 'Sala' })).toBeVisible();
});

test('pairs a new Android TV with the code it shows', async ({ page }) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [ANDROID] };
  await openAdd(page);
  const dialog = addDialog(page);
  await card(page, 'TCL C7').click();

  await expect(dialog.getByRole('heading', { name: 'Digite o código da TV' })).toBeVisible();
  const field = dialog.getByLabel('Código da TV (0-9 e A-F)');
  await expect(field).toBeFocused();
  await expectSound(page);
  await field.fill('a3-f0');
  await expect(field).toHaveValue('A3F0');
  expect(tv.pairBodies()).toEqual([{}]);
  // O código completo segue sozinho.
  await field.fill('a3-f0 9c');

  await expect(dialog.getByRole('heading', { name: 'TV conectada' })).toBeVisible();
  expect(tv.pairBodies()).toEqual([{}, { code: 'A3F09C' }]);
  expect(tv.count('/permission/request')).toBe(0);
});

test('asks before the PC leaves its TV, then switches to the new one and pairs it', async ({
  page,
}) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [SAMSUNG, NEIGHBOR] };
  await openAdd(page);
  const dialog = addDialog(page);
  await card(page, 'TCL S65').click();
  await expect(dialog.getByRole('heading', { name: 'Trocar de TV?' })).toBeFocused();
  await expect(dialog).toContainText('pc-da-sala controla uma por vez.');
  await expectSound(page);
  expect(tv.count('/tvs/nearby/select')).toBe(0);
  await dialog.getByRole('button', { name: 'Trocar', exact: true }).click();

  await dialog.getByLabel('Código da TV (0-9 e A-F)').fill('A3F09C');
  await expect(dialog.getByRole('heading', { name: 'TV conectada' })).toBeVisible();
  expect(tv.requests.filter((r) => r.path === '/tvs/nearby/select')).toEqual([
    expect.objectContaining({ method: 'POST', body: { agentSlug: 'pc-sala', tvId: 'n2' } }),
  ]);
  expect(tv.requests.filter((r) => r.method === 'POST' && r.path === '/tvs')).toEqual([
    expect.objectContaining({ body: { agentSlug: 'pc-sala', name: 'TCL S65' } }),
  ]);
});

test('explains a TV that does not answer and asks again on retry', async ({ page }) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [SAMSUNG] };
  tv.permissionAnswer = 'unreachable';
  await openAdd(page);
  const dialog = addDialog(page);
  await card(page, 'Samsung UN50').click();

  await expect(dialog.getByRole('heading', { name: 'A TV não respondeu' })).toBeFocused();
  await expect(dialog.getByRole('alert')).toContainText('ligada e no mesmo Wi-Fi');
  await expectSound(page);
  tv.permissionAnswer = 'asked';
  await dialog.getByRole('button', { name: 'Tentar de novo' }).click();
  await expect(dialog.getByRole('button', { name: 'Já aceitei' })).toBeVisible();
  expect(tv.requests.filter((r) => r.method === 'POST' && r.path === '/tvs')).toHaveLength(1);
  expect(tv.count('/permission/request')).toBe(2);
});

test('goes back a step and returns the focus to the TV title when closed', async ({ page }) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [SAMSUNG] };
  await openAdd(page);
  const dialog = addDialog(page);
  await card(page, 'Samsung UN50').click();
  await expect(dialog.getByRole('button', { name: 'Já aceitei' })).toBeVisible();

  await dialog.getByRole('button', { name: 'Voltar' }).click();
  await expect(dialog.getByRole('heading', { name: 'Toque na sua TV' })).toBeFocused();
  await expect(dialog).toContainText('Passo 1 de 3');

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(switcherButton(page)).toBeFocused();
  await expect(page.getByRole('heading', { level: 1, name: 'Casa' })).toBeVisible();
});

test('searches by another PC from the small control, by keyboard too', async ({ page }) => {
  tv.nearby['pc-sala'] = { status: 'ok', items: [] };
  tv.nearby['pc-casa'] = { status: 'ok', items: [ANDROID, NEIGHBOR] };
  await openAdd(page);
  const dialog = addDialog(page);
  await expect(dialog.getByRole('heading', { name: 'Nenhuma TV encontrada' })).toBeFocused();
  await expectSound(page);

  const menu = dialog.getByRole('menu', { name: 'Por onde conectar a TV?' });
  await way(page).press('Enter');
  await expect(menu.getByRole('menuitemradio', { name: 'pc-da-sala' })).toBeFocused();
  await expect(menu.getByRole('menuitemradio', { name: 'pc-da-sala' })).toBeChecked();
  const off = menu.getByRole('menuitemradio', { name: /pc-do-escritorio/ });
  await expect(off).toBeDisabled();
  await expect(off).toContainText('desligado');
  await expect(menu.getByRole('menuitem', { name: 'Usar um PC novo' })).toHaveAttribute(
    'href',
    '/conectar',
  );
  await expectSound(page);
  // O Esc fecha só o menu.
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(way(page)).toBeFocused();

  await way(page).click();
  await menu.getByRole('menuitemradio', { name: 'pc-de-casa' }).click();
  // A TV que este PC já conectou não aparece de novo.
  await expect(card(page, 'TCL S65')).toBeVisible();
  await expect(card(page, 'TCL C7')).toHaveCount(0);
  await expect(way(page)).toContainText('pc-de-casa');

  tv.nearby['pc-casa'] = { status: 'ok', items: [ANDROID] };
  await way(page).click();
  await menu.getByRole('menuitem', { name: 'Procurar de novo' }).click();
  await expect(dialog.getByRole('heading', { name: 'Tudo conectado' })).toBeFocused();
  await expectSound(page);
  await dialog.locator('.view').getByRole('button', { name: 'Fechar' }).click();
  await expect(dialog).toBeHidden();
});

// Uma largura por teste: as cinco telas nas três larguras são 15 passadas do axe, mais do que cabe no prazo de um teste no WebKit.
for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [360, 412, 1280]) {
    test(`every screen fits at ${width} px, ${colorScheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      tv.nearby['pc-sala'] = {
        status: 'ok',
        items: [{ ...SAMSUNG, name: 'Samsung Crystal UHD 50 da varanda' }, NEIGHBOR, ANDROID],
      };
      await openAdd(page);
      const dialog = addDialog(page);
      await page.setViewportSize({ width, height: 740 });
      const fits = async () => {
        await expectSound(page);
        const cut = await dialog.locator('.body').evaluate((body) => ({
          x: body.scrollWidth - body.clientWidth,
          y: body.scrollHeight - body.clientHeight,
        }));
        expect(cut).toEqual({ x: 0, y: 0 });
      };
      await expect(card(page, 'TCL S65')).toBeVisible();
      await fits();
      await card(page, 'TCL S65').click();
      await expect(dialog.getByRole('heading', { name: 'Trocar de TV?' })).toBeVisible();
      await fits();
      await dialog.locator('.view').getByRole('button', { name: 'Voltar' }).click();
      await card(page, 'TCL C7').click();
      await expect(dialog.getByLabel('Código da TV (0-9 e A-F)')).toBeVisible();
      await fits();
      await dialog.getByRole('button', { name: 'Voltar' }).click();
      await card(page, 'Samsung').click();
      await expect(dialog.getByRole('button', { name: 'Já aceitei' })).toBeVisible();
      await fits();
      await dialog.getByRole('button', { name: 'Já aceitei' }).click();
      await expect(dialog.getByRole('heading', { name: 'TV conectada' })).toBeVisible();
      await fits();
    });
  }
}

test('with reduced motion nothing in the drawings moves', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  tv.nearby['pc-sala'] = { status: 'ok', items: [SAMSUNG] };
  await openAdd(page);
  const dialog = addDialog(page);
  const moving = () =>
    dialog.evaluate(
      (root) =>
        root.getAnimations({ subtree: true }).filter((item) => item.playState === 'running').length,
    );
  await expect(card(page, 'Samsung UN50')).toBeVisible();
  expect(await moving()).toBe(0);
  await card(page, 'Samsung UN50').click();
  await expect(dialog.getByRole('heading', { name: 'Aceite na TV' })).toBeVisible();
  expect(await moving()).toBe(0);
});

/** Made-up TVs, with a long name, accents and two equal names among them. */
const ROOMS = [
  'Sala',
  'Televisão do Sótão',
  'Sala',
  'Samsung Crystal UHD 50 da varanda dos fundos',
];
const manyTvs = (count: number) =>
  Array.from({ length: count }, (_, at) => ({
    id: `m${String(at).padStart(2, '0')}`,
    kind: at % 2 ? 'samsung' : 'android',
    name: ROOMS[at] ?? `Aparelho ${at + 1}`,
    controlled: false,
  }));

test.describe('many TVs on a small phone', () => {
  test.use({ viewport: { width: 320, height: 568 } });

  const rowsOf = (page: Page) =>
    addDialog(page).getByRole('list', { name: 'TVs encontradas' }).getByRole('button');
  const edges = (page: Page) =>
    addDialog(page)
      .locator('ul.edge-fade')
      .evaluate((list) =>
        ['--fade-before', '--fade-after'].map((side) =>
          getComputedStyle(list).getPropertyValue(side),
        ),
      );

  for (const count of [3, 20]) {
    test(`${count} TVs scroll in their own list, between the title and the control`, async ({
      page,
    }) => {
      tv.nearby['pc-sala'] = { status: 'ok', items: manyTvs(count) };
      await openAdd(page);
      const dialog = addDialog(page);
      const heading = dialog.getByRole('heading', { name: 'Toque na sua TV' });
      await expect(heading).toBeFocused();
      await expect(rowsOf(page)).toHaveCount(count);
      await expectSound(page);
      const last = rowsOf(page).last();
      await last.scrollIntoViewIfNeeded();
      // Half a pixel may stay out: the scroll stops on whole pixels.
      await expect(last).toBeInViewport({ ratio: 0.98 });
      await expect(heading).toBeInViewport({ ratio: 1 });
      await expect(way(page)).toBeInViewport({ ratio: 1 });
      const sizes = await dialog.evaluate((root) => {
        const over = (item: Element) => [
          item.scrollWidth - item.clientWidth,
          item.scrollHeight - item.clientHeight,
        ];
        const heights = [...root.querySelectorAll('app-tv-found-list li button')].map(
          (row) => row.getBoundingClientRect().height,
        );
        return {
          sheet: over(root.querySelector('.body')!),
          sideways: over(root.querySelector('app-tv-found-list ul')!)[0],
          lowest: Math.min(...heights),
        };
      });
      expect(sizes.sheet).toEqual([0, 0]);
      expect(sizes.sideways).toBe(0);
      expect(sizes.lowest).toBeGreaterThanOrEqual(56);
      await expectSound(page);
    });
  }

  test('fades only the side that has more rows', async ({ page }) => {
    tv.nearby['pc-sala'] = { status: 'ok', items: manyTvs(20) };
    await openAdd(page);
    const rows = rowsOf(page);
    await expect.poll(() => edges(page)).toEqual(['0px', '24px']);
    await rows.nth(10).scrollIntoViewIfNeeded();
    await expect.poll(() => edges(page)).toEqual(['24px', '24px']);
    await rows.last().scrollIntoViewIfNeeded();
    await expect.poll(() => edges(page)).toEqual(['24px', '0px']);
  });

  test('the last row is in place within half a second', async ({ page }) => {
    tv.nearby['pc-sala'] = { status: 'ok', items: manyTvs(20) };
    await openAdd(page);
    await expect(rowsOf(page)).toHaveCount(20);
    const ends = await rowsOf(page)
      .last()
      .evaluate((row) => {
        const { animationDelay, animationDuration } = getComputedStyle(row.closest('li')!);
        return (parseFloat(animationDelay) + parseFloat(animationDuration)) * 1000;
      });
    expect(ends).toBeGreaterThan(0);
    expect(ends).toBeLessThanOrEqual(500);
  });

  test('a touch on a row goes to the next step', async ({ page }) => {
    tv.nearby['pc-sala'] = { status: 'ok', items: manyTvs(20) };
    await openAdd(page);
    await rowsOf(page).nth(12).tap();
    await expect(
      addDialog(page).getByRole('heading', { name: 'Digite o código da TV' }),
    ).toBeVisible();
    await expect(rowsOf(page)).toHaveCount(0);
    expect(tv.requests.filter((r) => r.path === '/tvs/nearby/select')).toEqual([
      expect.objectContaining({ body: { agentSlug: 'pc-sala', tvId: 'm12' } }),
    ]);
  });

  test('the keyboard filters, clears and chooses, with reduced motion too', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    tv.nearby['pc-sala'] = { status: 'ok', items: manyTvs(20) };
    await openAdd(page);
    const dialog = addDialog(page);
    const field = dialog.getByRole('searchbox', { name: 'Filtrar pelo nome' });
    await field.focus();
    await page.keyboard.type('garagem');
    await expect(dialog.getByText('Nenhuma TV com esse nome.')).toBeVisible();
    await expectSound(page);
    await dialog.getByRole('button', { name: 'Limpar' }).press('Enter');
    await expect(field).toBeFocused();
    await expect(rowsOf(page)).toHaveCount(20);
    await page.keyboard.type('SOTAO');
    await expect(rowsOf(page)).toHaveCount(1);
    expect(tv.requests.filter((r) => r.path === '/tvs/nearby')).toHaveLength(1);
    const row = rowsOf(page).first();
    await expect(row).toHaveAccessibleName('Televisão do Sótão Samsung');
    await row.focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('heading', { name: 'Aceite na TV' })).toBeFocused();
  });
});

import { Locator, Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import {
  MockShortcut,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  // Números e touchpad são opcionais (Personalizar) e começam desligados; como no `tv.spec.ts`,
  // liga os dois para a conta que entrar, sem pisar em escolhas que um teste já tenha gravado.
  await page.addInitScript(() => {
    const accountId = localStorage.getItem('uniover.account-id');
    if (!accountId) return;
    const key = `uniover.tv.prefs.v2.${encodeURIComponent(accountId)}`;
    if (localStorage.getItem(key) === null) {
      localStorage.setItem(key, JSON.stringify({ showNumbers: true, showTouchpad: true }));
    }
  });
});

async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

/** Entra, abre /tv e entrega o instantâneo que a API manda ao abrir o fluxo (estado e atalhos). */
async function openTv(page: Page, path = '/tv') {
  await signIn(page);
  await page.goto(path);
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
}

async function expectNoVerticalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollHeight - window.innerHeight,
  );
  expect(overflow, 'a tela não pode rolar na vertical').toBeLessThanOrEqual(0);
}

/**
 * Todos os azulejos têm exatamente o mesmo tamanho e são quadrados (largura = altura), com a caixa medida no navegador:
 * ícone quadrado, banner, sem ícone e imagem quebrada ficam iguais. Devolve a medida comum.
 */
async function expectSameSquares(tiles: Locator): Promise<number> {
  const sizes = await tiles.evaluateAll((els) =>
    els.map((el) => {
      const box = el.getBoundingClientRect();
      return { width: box.width, height: box.height };
    }),
  );
  expect(sizes.length, 'azulejos medidos').toBeGreaterThan(0);
  for (const [index, size] of sizes.entries()) {
    expect(size.width, `azulejo ${index + 1}: largura = altura`).toBeCloseTo(size.height, 1);
    expect(size.width, `azulejo ${index + 1}: o mesmo tamanho do primeiro`).toBeCloseTo(
      sizes[0].width,
      1,
    );
  }
  return sizes[0].width;
}

const button = (root: Page | Locator, name: string) =>
  root.getByRole('button', { name, exact: true });

/**
 * Os atalhos de cima são só o ícone do app: o nome está no nome acessível (e na dica) do botão. O azulejo de escolher
 * apps, no fim da faixa quando sobra app instalado fora do controle, não é atalho e fica de fora da conta.
 */
async function expectChipNames(page: Page, names: string[]) {
  const chips = page.locator('.shortcuts .shortcut:not(.add)');
  await expect(chips).toHaveCount(names.length);
  for (const [index, name] of names.entries()) {
    await expect(chips.nth(index)).toHaveAccessibleName(name);
  }
}

const appsDialog = (page: Page) => page.getByRole('dialog', { name: 'Apps da TV' });

/**
 * Apps que a TV informou como instalados, nenhum no controle: é só daqui que saem as sugestões (as marcas conhecidas
 * primeiro). O Max saiu da TV e nunca pode ser sugerido.
 */
function installedApps(): MockShortcut[] {
  const apps: [string, string, boolean][] = [
    ['Netflix', 'com.netflix.ninja', true],
    ['YouTube', 'com.google.android.youtube.tv', true],
    ['Prime Video', 'com.amazon.amazonvideo.livingroom', true],
    ['Disney+', 'com.disney.disneyplus', true],
    ['Globoplay', 'com.globo.globotv', true],
    ['Spotify', 'com.spotify.tv.android', true],
    ['Plex', 'com.plexapp.android', true],
    ['Max', 'com.wbd.stream', false],
  ];
  return apps.map(([tvLabel, pkg, installed], index) => ({
    id: `00000000-0000-4000-8000-0000000002${String(index + 1).padStart(2, '0')}`,
    position: index + 1,
    package: pkg,
    tvLabel,
    customLabel: null,
    enabled: false,
    installed,
  }));
}

const menuDialog = (page: Page) => page.getByRole('dialog', { name: 'Mais opções' });

/** Abre o menu pelos três pontos do cabeçalho. */
async function openMenu(page: Page) {
  await button(page, 'Mais opções').click();
  await expect(menuDialog(page)).toBeVisible();
}

/** Abre o painel Apps pelo menu dos três pontos, o caminho de quem usa a tela (o menu sai antes de o painel abrir). */
async function openApps(page: Page) {
  await openMenu(page);
  await menuDialog(page).getByRole('button', { name: 'Apps da TV' }).click();
  await expect(appsDialog(page)).toBeVisible();
  await expect(menuDialog(page)).toHaveCount(0);
}

test.describe('controle: fileira de atalhos', () => {
  test('o modal Apps mantém a forma da espera enquanto a lista chega', async ({ page }) => {
    let release!: () => void;
    tv.shortcutsGate = new Promise<void>((resolve) => (release = resolve));

    await signIn(page);
    await page.goto('/tv');
    await waitForTvStream(page, tv);
    await emitSse(page, 'tv.state', tv.state);
    await openApps(page);

    const skeleton = appsDialog(page).locator('.loading');
    await expect(skeleton).toBeVisible();
    await expect(skeleton.locator('.ui-skeleton.bar')).toBeVisible();
    await expect(skeleton.locator('.ui-skeleton.line')).toHaveCount(2);
    await expect(appsDialog(page).locator('.empty')).toHaveCount(0);

    release();
    await expect(appsDialog(page).locator('.bar')).toBeVisible();
  });

  test('os atalhos são azulejos que abrem o app ao toque, como "Atalho n" quando nada os nomeia', async ({
    page,
  }) => {
    await openTv(page);
    for (const n of [1, 2, 3]) await expect(button(page, `Atalho ${n}`)).toBeVisible();
    // O pacote não aparece na tela de controle.
    await expect(page.getByText('exemplo.pacote')).toHaveCount(0);
    // O chip "Apps" saiu da fileira: o painel abre pelo menu dos três pontos do cabeçalho.
    await expect(page.locator('.apps-chip')).toHaveCount(0);

    await button(page, 'Atalho 2').click();
    await expect.poll(() => tv.count(`/shortcuts/${tv.shortcuts[1].id}/launch`)).toBe(1);
    await expect(page.getByText('App aberto na TV.')).toBeVisible();

    // Um nome dado pelo dono, chegando pelo fluxo, passa a valer.
    await emitSse(
      page,
      'tv.shortcuts',
      tv.shortcuts.map((s) => (s.position === 2 ? { ...s, customLabel: 'Sala' } : s)),
    );
    await expect(button(page, 'Sala')).toBeVisible();
    await expect(button(page, 'Atalho 2')).toHaveCount(0);
  });

  test('o nome do atalho é o do dono, depois o que o agente publica para o app, só então "Atalho n"', async ({
    page,
  }) => {
    tv.shortcuts = tv.shortcuts.map((s) => ({
      ...s,
      customLabel: s.position === 1 ? 'Sala' : null,
      tvLabel: s.position <= 2 ? ['YouTube', 'Spotify'][s.position - 1] : null,
    }));
    await openTv(page);
    await expectChipNames(page, ['Sala', 'Spotify', 'Atalho 3']);

    // O mesmo nome nas linhas do modal de apps, e a busca acha pelo nome que o agente publicou.
    await openApps(page);
    const names = appsDialog(page).locator('.row .name');
    await expect(names).toHaveText(['Sala', 'Spotify', 'Atalho 3']);
    await appsDialog(page).getByRole('searchbox', { name: 'Buscar app' }).fill('spot');
    await expect(names).toHaveText(['Spotify']);
  });

  test('os atalhos seguem a ordem de posição da API', async ({ page }) => {
    tv.shortcuts = [3, 1, 2].map((position) => ({
      ...tv.shortcuts[position - 1],
      customLabel: `App ${position}`,
    }));
    await openTv(page);
    // A API entrega por posição e o app mantém essa ordem (aqui a lista chega embaralhada e sai por posição).
    await expectChipNames(page, ['App 1', 'App 2', 'App 3']);
  });

  test('sem atalho ativo o dono vê sugestões da altura de um azulejo, sem salto e sem texto de erro', async ({
    page,
  }) => {
    await openTv(page);
    const tile = (await page.locator('.shortcuts .shortcut').first().boundingBox())!;
    const stageTop = (await page.locator('.viewport').boundingBox())!.y;

    const apps = installedApps();
    await emitSse(page, 'tv.shortcuts', apps);
    const suggestions = page.locator('.shortcuts .shortcut.suggestion');
    await expect(suggestions.first()).toBeVisible();
    // Nenhuma é um atalho de verdade, e a dica de texto deu lugar a elas.
    await expect(page.locator('.shortcuts .shortcut:not(.suggestion)')).toHaveCount(0);
    await expect(page.getByText('Fixe apps aqui: abra o menu, no topo.')).toHaveCount(0);
    for (const name of ['YouTube', 'Netflix', 'Prime Video']) {
      await expect(
        page.getByRole('button', { name: `Sugestão: ${name}`, exact: true }),
      ).toBeVisible();
    }
    // Quantas cabem vem da largura medida da faixa: lado a lado, sem rolar e com folga; uma a mais não caberia.
    const strip = (await page.locator('app-tv-shortcut-row .top').boundingBox())!;
    const count = await suggestions.count();
    expect(count).toBe(
      Math.min(apps.filter((app) => app.installed).length, Math.floor((strip.width - 8) / 68)),
    );
    await expect(page.getByRole('button', { name: 'Sugestão: Max', exact: true })).toHaveCount(0);
    const first = (await suggestions.first().boundingBox())!;
    const last = (await suggestions.last().boundingBox())!;
    expect(first.x, 'folga à esquerda').toBeGreaterThanOrEqual(strip.x + 8 - 1);
    expect(last.x + last.width, 'folga à direita').toBeLessThanOrEqual(
      strip.x + strip.width - 8 + 1,
    );
    expect(
      await page.locator('ul.shortcuts').evaluate((el) => el.scrollWidth <= el.clientWidth),
      'a faixa não rola',
    ).toBe(true);
    // Mesma altura e mesma largura do azulejo de um atalho: o palco não sobe nem desce.
    for (const box of [first, last]) {
      expect(Math.abs(box.height - tile.height), 'altura').toBeLessThanOrEqual(1);
      expect(Math.abs(box.width - tile.width), 'largura').toBeLessThanOrEqual(1);
    }
    expect((await page.locator('.viewport').boundingBox())!.y, 'o palco não salta').toBeCloseTo(
      stageTop,
      0,
    );
    await expect(page.getByText(/sem atalhos/i)).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expectNoHorizontalScroll(page);
    await expectNoVerticalScroll(page);
  });

  test('a fileira vazia já na abertura mostra ao dono as sugestões dos apps instalados na TV', async ({
    page,
  }) => {
    tv.shortcuts = installedApps();
    await openTv(page);
    await expect(page.locator('.shortcuts .shortcut.suggestion').first()).toBeVisible();
    await expect(page.locator('.shortcuts .shortcut:not(.suggestion)')).toHaveCount(0);
    await expect(page.getByText('Fixe apps aqui: abra o menu, no topo.')).toHaveCount(0);
    // Tocar numa sugestão só abre o painel dela: nada vai à TV nem à lista de atalhos. O aquecimento e o sinal de presença
    // (o toque em si) não são comandos para a TV, e por isso ficam de fora da conta.
    await page.getByRole('button', { name: 'Sugestão: Netflix', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Netflix' })).toBeVisible();
    expect(
      tv.requests.filter((r) => r.method !== 'GET' && r.path !== '/wake' && r.path !== '/presence'),
    ).toEqual([]);
    await expectNoVerticalScroll(page);
  });

  test('muitos atalhos rolam na faixa, todos do mesmo tamanho, sem rolagem da tela', async ({
    page,
  }) => {
    tv.shortcuts = Array.from({ length: 9 }, (_, index) => ({
      id: `00000000-0000-4000-8000-0000000000${String(index + 10)}`,
      position: index + 1,
      package: `exemplo.pacote.app${index + 1}`,
      tvLabel: null,
      customLabel: `Aplicativo número ${index + 1}`,
      enabled: true,
      installed: true,
    }));
    await openTv(page);
    const strip = page.locator('.shortcuts');
    expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await strip.evaluate((el) => getComputedStyle(el).scrollSnapType)).toContain('x');
    await strip.evaluate((el) => el.scrollTo({ left: 400 }));
    await expect.poll(() => strip.evaluate((el) => el.scrollLeft)).toBeGreaterThan(100);
    await expectSameSquares(page.locator('.shortcuts .shortcut'));
    await expectNoHorizontalScroll(page);
    await expectNoVerticalScroll(page);
  });
});

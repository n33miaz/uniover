import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Locator, Page, TestInfo } from '@playwright/test';
import { GUEST, IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { FIT_CASES, FitCase, sideDrawingBanner } from './icon-fit-icons';
import { toDataUri } from './synthetic-icons';
import { sampleColors, shoot } from './pixels';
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

/** Onde os prints vão (a pasta de resultados do Playwright, a menos que o executor aponte outra). */
const SHOTS = process.env['ICON_FIT_SHOTS'] ?? 'test-results';
/** Lado do azulejo da fileira de cima. */
const TILE = 60;

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

async function signIn(page: Page) {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
}

async function showTv(page: Page) {
  // Só o fluxo da TV segue aberto: a Início também lê o estado (o convidado chega a ela pelo cartão) e o solta ao sair.
  await waitForTvStream(page, tv);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
}

async function openTv(page: Page) {
  await signIn(page);
  await page.goto('/tv');
  await showTv(page);
}

/** Um atalho por caso, na ordem dada, com o ícone sintético de cada um. */
function shortcutsFor(cases: readonly FitCase[]): MockShortcut[] {
  return cases.map((item, index) => ({
    id: `00000000-0000-4000-8000-0000000004${String(index).padStart(2, '0')}`,
    position: index + 1,
    package: `exemplo.ajuste.app${index + 1}`,
    tvLabel: item.name,
    customLabel: null,
    enabled: true,
    installed: true,
    iconDataUri: item.uri,
  }));
}

const button = (root: Page | Locator, name: string) =>
  root.getByRole('button', { name, exact: true });
const appsDialog = (page: Page) => page.getByRole('dialog', { name: 'Apps da TV' });

/** Abre o painel Apps pelo menu dos três pontos, como quem usa a tela (o menu sai antes de o painel abrir). */
async function openApps(page: Page) {
  await button(page, 'Mais opções').click();
  const menu = page.getByRole('dialog', { name: 'Mais opções' });
  await expect(menu).toBeVisible();
  await menu.getByRole('button', { name: 'Apps da TV' }).click();
  await expect(menu).toHaveCount(0);
}

async function settleMotion(page: Page) {
  await page.evaluate(() =>
    Promise.all(
      document
        .getAnimations()
        .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    ),
  );
}

/** Claro como a superfície do tema claro ou o branco: nenhum canal abaixo de 205. */
const isLight = ([r, g, b]: number[]) => Math.min(r, g, b) >= 205;

/** O ícone já carregou e já foi medido (o que tem margem a aparar ganha o `transform`), com a tela já redesenhada. */
async function expectMeasured(tile: Locator, item: FitCase) {
  const image = tile.locator('img');
  await expect
    .poll(() =>
      image.evaluate(
        (el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0,
      ),
    )
    .toBe(true);
  if (item.trimmed) {
    await expect
      .poll(() => image.evaluate((el) => (el as HTMLElement).style.transform))
      .not.toBe('');
  }
  await image.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

/** O fator de escala do `transform` da imagem (1 quando não há). */
const imageScale = (tile: Locator) =>
  tile.locator('img').evaluate((el) => {
    const matrix = getComputedStyle(el).transform;
    if (matrix === 'none') return 1;
    return Number(/matrix\(([^,]+),/.exec(matrix)![1]);
  });

/**
 * Mede o azulejo no navegador, pelo que ele desenha de verdade (um print da janela): o ícone enche o azulejo (`cover`,
 * sem folga), e quando o ícone tem cor própria nenhum ponto perto das bordas ou dos cantos é claro. Os pontos ficam a
 * 3 px das bordas (dentro do fio do azulejo) e nos cantos, por dentro do arredondamento.
 */
async function expectFilledTile(
  page: Page,
  info: TestInfo,
  tile: Locator,
  item: FitCase,
  where: string,
) {
  const label = `${item.name} (${where})`;
  await expectMeasured(tile, item);

  const style = await tile.locator('img').evaluate((el) => {
    const css = getComputedStyle(el);
    const host = el.parentElement!.getBoundingClientRect();
    return {
      objectFit: css.objectFit,
      padding: [css.paddingTop, css.paddingRight, css.paddingBottom, css.paddingLeft],
      // A caixa de layout (sem o `transform` do recorte) é a do azulejo.
      same: [
        (el as HTMLElement).offsetWidth - host.width,
        (el as HTMLElement).offsetHeight - host.height,
      ],
    };
  });
  expect(style.objectFit, label).toBe('cover');
  expect(style.padding, `${label}: sem folga interna`).toEqual(['0px', '0px', '0px', '0px']);
  for (const delta of style.same)
    expect(Math.abs(delta), `${label}: a imagem é o azulejo`).toBeLessThan(0.6);

  const scale = await imageScale(tile);
  if (item.trimmed) {
    expect(scale, `${label}: a margem própria foi aparada`).toBeGreaterThan(1.1);
    expect(scale, `${label}: sem cortar o desenho`).toBeLessThan(1.4);
  } else {
    expect(scale, `${label}: sem margem a aparar`).toBeLessThan(1.05);
  }
  if (!item.own) return;

  // Inteiro à vista (no meio da faixa que rola): um azulejo meio escondido mostraria o fundo da página nos pontos de fora.
  await tile.evaluate((el) => el.scrollIntoView({ block: 'nearest', inline: 'center' }));
  const box = (await tile.boundingBox())!;
  const side = box.width;
  const screenSize = page.viewportSize()!;
  expect(box.x, `${label}: azulejo à vista`).toBeGreaterThanOrEqual(0);
  expect(box.x + side, `${label}: azulejo à vista`).toBeLessThanOrEqual(screenSize.width);
  const strip = await page.locator('.shortcuts').boundingBox();
  if (where === 'fileira' && strip) {
    expect(box.x + side, `${label}: dentro da faixa`).toBeLessThanOrEqual(
      strip.x + strip.width + 0.5,
    );
    expect(box.x, `${label}: dentro da faixa`).toBeGreaterThanOrEqual(strip.x - 0.5);
  }
  const radius = await tile.evaluate((el) => parseFloat(getComputedStyle(el).borderTopLeftRadius));
  const along = Array.from({ length: 9 }, (_, index) => side * (0.2 + (0.6 * index) / 8));
  const corner = radius * (1 - Math.SQRT1_2) + 2.5;
  const at = (dx: number, dy: number): [number, number] => [box.x + dx, box.y + dy];
  const points: [number, number][] = [
    ...along.flatMap((t): [number, number][] => [
      at(t, 3),
      at(t, side - 3),
      at(3, t),
      at(side - 3, t),
    ]),
    at(corner, corner),
    at(side - corner, corner),
    at(corner, side - corner),
    at(side - corner, side - corner),
  ];
  const colors = await sampleColors(page, await shoot(page, info), points);
  const light = colors
    .map((color, index) => ({ color, at: points[index] }))
    .filter(({ color }) => color[3] === 255 && isLight(color));
  expect(light, `${label}: ponto claro nas bordas ou nos cantos do azulejo`).toEqual([]);
}

test.describe('ícone sem borda: o desenho do app enche o azulejo', () => {
  for (const scheme of ['light', 'dark'] as const) {
    test(`na fileira de cima e no painel Apps, com todos os formatos de ícone (${scheme})`, async ({
      page,
    }, info) => {
      await page.emulateMedia({ colorScheme: scheme });
      tv.shortcuts = shortcutsFor(FIT_CASES);
      await openTv(page);

      const row = page.locator('.shortcuts .shortcut app-tv-app-icon');
      await expect(row).toHaveCount(FIT_CASES.length);
      for (const [index, item] of FIT_CASES.entries()) {
        await expectFilledTile(page, info, row.nth(index), item, 'fileira');
      }
      await page.locator('.shortcuts').evaluate((el) => el.scrollTo({ left: 0 }));
      await expectNoHorizontalScroll(page);
      await screenshot(page, join(SHOTS, `icon-fit-controle-${scheme}-${info.project.name}.png`));

      await openApps(page);
      const dialog = appsDialog(page);
      await expect(dialog).toBeVisible();
      await settleMotion(page);
      const tiles = dialog.locator('.row app-tv-app-icon');
      await expect(tiles).toHaveCount(FIT_CASES.length);
      for (const [index, item] of FIT_CASES.entries()) {
        await tiles.nth(index).scrollIntoViewIfNeeded();
        await expectFilledTile(page, info, tiles.nth(index), item, 'painel Apps');
      }
      await dialog.locator('.row').first().scrollIntoViewIfNeeded();
      await settleMotion(page);
      await screenshot(page, join(SHOTS, `icon-fit-painel-${scheme}-${info.project.name}.png`));
    });
  }

  test('o canto arredondado recorta também a imagem ampliada (o WebKit não o aplica sozinho a um filho transformado)', async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme: 'light' });
    tv.shortcuts = shortcutsFor([FIT_CASES[0]]);
    await openTv(page);
    const tile = page.locator('.shortcuts .shortcut app-tv-app-icon').first();
    await expectMeasured(tile, FIT_CASES[0]);
    const box = (await tile.boundingBox())!;
    // O ícone do CineVS é preto até a borda: logo depois do arco o pixel é o do botão, claro, e bem dentro é preto.
    const [outside, inside] = await sampleColors(page, await shoot(page, info), [
      [box.x + 0.8, box.y + 0.8],
      [box.x + 10, box.y + 10],
    ]);
    expect(isLight(outside), 'fora do arco aparece o fundo do botão').toBe(true);
    expect(Math.max(...inside.slice(0, 3)), 'dentro do arco o ícone é escuro').toBeLessThan(60);
  });

  test('o mesmo ícone em outro azulejo já nasce ajustado, sem uma segunda medida', async ({
    page,
  }) => {
    tv.shortcuts = shortcutsFor([FIT_CASES[0], FIT_CASES[0], FIT_CASES[0]]);
    await openTv(page);
    const tiles = page.locator('.shortcuts .shortcut app-tv-app-icon');
    await expect(tiles).toHaveCount(3);
    const scales: number[] = [];
    for (let index = 0; index < 3; index++) {
      await expectMeasured(tiles.nth(index), FIT_CASES[0]);
      scales.push(await imageScale(tiles.nth(index)));
    }
    expect(scales[1]).toBeCloseTo(scales[0], 3);
    expect(scales[2]).toBeCloseTo(scales[0], 3);
    // O painel mostra o mesmo ícone: já vem medido, com o mesmo recorte da fileira.
    await openApps(page);
    await settleMotion(page);
    const panel = appsDialog(page).locator('.row app-tv-app-icon').first();
    await expectMeasured(panel, FIT_CASES[0]);
    expect(await imageScale(panel)).toBeCloseTo(scales[0], 3);
  });
});

/**
 * The icons the app ships, and the scale each one had before the image was read whole and a logo was told from a tile. Only
 * the five that were cropped change; the others keep their look.
 */
const SHIPPED: readonly { name: string; package: string; before: number }[] = [
  { name: 'apple-music.svg', package: 'samsung.app.id3201908019041', before: 1.667 },
  { name: 'apple-tv.png', package: 'samsung.app.id3201807016597', before: 1 },
  { name: 'deezer.png', package: 'samsung.app.id3201608010191', before: 1 },
  { name: 'disney-plus.png', package: 'samsung.app.id3201901017640', before: 1 },
  { name: 'globoplay.png', package: 'samsung.app.id3201908019022', before: 1 },
  { name: 'internet.svg', package: 'samsung.app.id3202010022079', before: 1.667 },
  { name: 'max.png', package: 'samsung.app.id3202301029760', before: 1 },
  { name: 'netflix.png', package: 'samsung.app.id3201907018807', before: 1 },
  { name: 'paramount-plus.png', package: 'samsung.app.id3201710014981', before: 1 },
  { name: 'pluto-tv.png', package: 'samsung.app.id3201808016802', before: 1 },
  { name: 'prime-video.png', package: 'samsung.app.id3201910019365', before: 1 },
  { name: 'samsung-tv-plus.svg', package: 'com.samsung.tv.tvPlusDeeplinker', before: 1.975 },
  { name: 'spotify.png', package: 'samsung.app.id3201606009684', before: 1 },
  { name: 'twitch.png', package: 'samsung.app.id3202203026841', before: 1.472 },
  { name: 'youtube-kids.svg', package: 'samsung.app.id3201611010983', before: 1.667 },
  { name: 'youtube.png', package: 'samsung.app.id111299001912', before: 1 },
];

test.describe('the drawing is never cropped by the tile', () => {
  test('every icon the app ships is shown whole', async ({ page }) => {
    const shipped = readdirSync(join(process.cwd(), 'public/tv/app-icons')).sort();
    expect(SHIPPED.map((icon) => icon.name)).toEqual(shipped);
    tv.shortcuts = shortcutsFor(
      SHIPPED.map(({ name }) => ({ name, uri: '', trimmed: false, own: true })),
    ).map((shortcut, index) => ({
      ...shortcut,
      package: SHIPPED[index].package,
      iconDataUri: null,
    }));
    await openTv(page);
    const tiles = page.locator('.shortcuts .shortcut app-tv-app-icon');
    await expect(tiles).toHaveCount(SHIPPED.length);
    const after: Record<string, number> = {};
    for (const [index, { name }] of SHIPPED.entries()) {
      await expect(tiles.nth(index).locator('img')).toHaveAttribute('src', new RegExp(name));
      await expectMeasured(tiles.nth(index), { name, uri: '', trimmed: false, own: true });
      after[name] = await imageScale(tiles.nth(index));
    }
    expect(after).toEqual(Object.fromEntries(SHIPPED.map(({ name }) => [name, 1])));
    expect(SHIPPED.filter(({ before }) => before !== 1)).toHaveLength(5);
  });

  test('a banner with the drawing on one side shows all of it, on its own plate', async ({
    page,
  }, info) => {
    tv.shortcuts = shortcutsFor([
      { name: 'Banner', uri: toDataUri(sideDrawingBanner()), trimmed: true, own: true },
    ]);
    await openTv(page);
    const tile = page.locator('.shortcuts .shortcut app-tv-app-icon').first();
    await expectMeasured(tile, FIT_CASES[0]);
    const box = (await tile.boundingBox())!;
    // The window is the right 180 px of the banner: the disc goes from 23 to 50 px of the 60 px tile.
    const colors = await sampleColors(
      page,
      await shoot(page, info),
      [20, 27, 37, 46, 54].map((x) => [box.x + x, box.y + 30] as const),
    );
    expect(colors.map(isLight)).toEqual([false, true, true, true, false]);
  });
});

/** Quanto sobra (em px) entre a borda da fileira e o primeiro e o último azulejo. */
async function rowGaps(page: Page) {
  const top = (await page.locator('.top').boundingBox())!;
  const chips = page.locator('.shortcuts .shortcut');
  const first = (await chips.first().boundingBox())!;
  const last = (await chips.last().boundingBox())!;
  return {
    left: first.x - top.x,
    right: top.x + top.width - (last.x + last.width),
    width: first.width,
    height: first.height,
    top,
  };
}

test.describe('atalhos maiores e centralizados', () => {
  test('todos medem 60 px, quadrados, e a fileira fica centralizada quando cabe', async ({
    page,
  }, info) => {
    for (const count of [1, 3, 4]) {
      tv.shortcuts = shortcutsFor(FIT_CASES.slice(0, count));
      if (count === 1) {
        await openTv(page);
      } else {
        await emitSse(page, 'tv.shortcuts', tv.shortcuts);
      }
      // Sem o azulejo de escolher apps (o `+` do fim da fileira): a conta é dos atalhos.
      await expect(page.locator('.shortcuts .shortcut:not(.add)')).toHaveCount(count);
      const gaps = await rowGaps(page);
      expect(gaps.width, `${count} atalhos: largura`).toBeCloseTo(TILE, 0);
      expect(gaps.height, `${count} atalhos: altura`).toBeCloseTo(TILE, 0);
      expect(
        Math.abs(gaps.left - gaps.right),
        `${count} atalhos: centralizados`,
      ).toBeLessThanOrEqual(1.5);
      expect(gaps.left, `${count} atalhos: sobra dos dois lados`).toBeGreaterThan(8);
      await expectNoHorizontalScroll(page);
      await screenshot(
        page,
        join(SHOTS, `icon-fit-centralizada-${String(count)}-${info.project.name}.png`),
      );
    }
  });

  test('passando da largura a fileira rola alinhada ao início, e o último chega ao fim', async ({
    page,
  }) => {
    tv.shortcuts = shortcutsFor([...FIT_CASES, ...FIT_CASES.slice(0, 4)]);
    await openTv(page);
    const strip = page.locator('.shortcuts');
    expect(await strip.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
    expect(await strip.evaluate((el) => el.scrollLeft)).toBe(0);
    const stripBox = (await strip.boundingBox())!;
    const first = (await page.locator('.shortcuts .shortcut').first().boundingBox())!;
    // O primeiro azulejo começa no início da faixa (os 5 px de folga do anel de foco são devolvidos pela margem).
    expect(first.x - stripBox.x).toBeCloseTo(5, 0);
    await strip.evaluate((el) => el.scrollTo({ left: el.scrollWidth }));
    await expect
      .poll(() => strip.evaluate((el) => el.scrollLeft + el.clientWidth >= el.scrollWidth - 1))
      .toBe(true);
    const last = (await page.locator('.shortcuts .shortcut').last().boundingBox())!;
    expect(last.x + last.width).toBeLessThanOrEqual(stripBox.x + stripBox.width + 0.5);
    expect(last.x).toBeGreaterThanOrEqual(stripBox.x);
    await expectNoHorizontalScroll(page);
  });

  test('o controle segue sem rolar, com o anel grande e todos os alvos com 44 px ou mais', async ({
    page,
  }, info) => {
    tv.shortcuts = shortcutsFor(FIT_CASES.slice(0, 5));
    await openTv(page);
    const ring = (await page.locator('.ring').boundingBox())!;
    const stage = (await page.locator('.viewport').boundingBox())!;
    const viewport = page.viewportSize()!;
    const scroll = await page.evaluate(() => ({
      vertical: document.documentElement.scrollHeight - window.innerHeight,
      horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    const bottom = (await page.locator('.bottom').boundingBox())!;
    const tile = (await page.locator('.shortcuts .shortcut').first().boundingBox())!;
    const top = (await page.locator('.top').boundingBox())!;
    console.log(
      `medidas ${info.project.name} ${viewport.width}x${viewport.height}: ` +
        JSON.stringify({
          azulejo: [tile.width, tile.height],
          fileira: top.height,
          anel: [ring.width, ring.height],
          palco: [stage.width, stage.height],
          vazioEmbaixo: viewport.height - (bottom.y + bottom.height),
        }),
    );
    expect(scroll.vertical, 'a tela não rola na vertical').toBeLessThanOrEqual(0);
    expect(scroll.horizontal, 'a tela não rola na horizontal').toBeLessThanOrEqual(0);
    if (info.project.name === 'iphone-12') {
      // On a short phone nothing but the strip and the keys takes height from the ring.
      expect(ring.width, 'anel no 390 x 664').toBeGreaterThanOrEqual(316);
    }
    expect(ring.width).toBeGreaterThanOrEqual(0.85 * Math.min(stage.width, stage.height));
    for (const name of ['Aumentar o volume', 'Voltar', 'OK', 'Mais opções', 'Mudo']) {
      const box = (await button(page, name).boundingBox())!;
      expect(box.width, name).toBeGreaterThanOrEqual(43.5);
      expect(box.height, name).toBeGreaterThanOrEqual(43.5);
    }
    for (const chip of await page.locator('.shortcuts .shortcut').all()) {
      const box = (await chip.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(43.5);
      expect(box.height).toBeGreaterThanOrEqual(43.5);
    }
  });

  test.describe('paisagem curta (844 x 390)', () => {
    test.use({ viewport: { width: 844, height: 390 } });

    test('os azulejos medem 60 px, a fileira fica centralizada na coluna da direita e nada rola', async ({
      page,
    }, info) => {
      tv.shortcuts = shortcutsFor(FIT_CASES.slice(0, 4));
      await openTv(page);
      const gaps = await rowGaps(page);
      expect(gaps.width).toBeCloseTo(TILE, 0);
      expect(gaps.height).toBeCloseTo(TILE, 0);
      expect(Math.abs(gaps.left - gaps.right)).toBeLessThanOrEqual(1.5);
      const scroll = await page.evaluate(() => ({
        vertical: document.documentElement.scrollHeight - window.innerHeight,
        horizontal: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      }));
      expect(scroll.vertical, 'a tela não rola na vertical').toBeLessThanOrEqual(0);
      expect(scroll.horizontal).toBeLessThanOrEqual(0);
      const bottom = (await page.locator('.bottom').boundingBox())!;
      expect(bottom.y + bottom.height).toBeLessThanOrEqual(390);
      await screenshot(page, join(SHOTS, `icon-fit-paisagem-${info.project.name}.png`));
    });
  });

  test('para o convidado (com a seta de volta à Início) a fileira também é de 60 px e centralizada', async ({
    page,
  }) => {
    tv.shortcuts = shortcutsFor(FIT_CASES.slice(0, 4));
    const invite = identity.seedInvite();
    await page.goto(`/convite#${invite.token}`);
    await expect(
      page.getByRole('heading', { level: 1, name: 'Criar Conta', exact: true }),
    ).toBeVisible();
    await page.getByLabel('E-mail').fill(GUEST.email);
    await page.getByLabel('Senha', { exact: true }).fill(GUEST.password);
    await page.getByLabel('Repita a senha').fill(GUEST.password);
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    // Toda conta entra pela Início; a convidada abre a TV pelo cartão dela.
    await expect(page).toHaveURL(/\/$/);
    await page.locator('article[data-module="tv"] a.card-link').click();
    await expect(page).toHaveURL(/\/tv\/$/);
    await showTv(page);
    await expect(
      page.locator('header.head').getByRole('link', { name: 'Voltar ao Início' }),
    ).toHaveAttribute('href', '/');
    await expect(page.locator('.shortcuts .shortcut')).toHaveCount(4);
    const gaps = await rowGaps(page);
    expect(gaps.width).toBeCloseTo(TILE, 0);
    expect(Math.abs(gaps.left - gaps.right)).toBeLessThanOrEqual(1.5);
    const vertical = await page.evaluate(
      () => document.documentElement.scrollHeight - window.innerHeight,
    );
    expect(vertical).toBeLessThanOrEqual(0);
    await expectNoHorizontalScroll(page);
  });
});

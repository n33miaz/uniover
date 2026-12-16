import { Locator, Page, TestInfo } from '@playwright/test';
import { mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { livreView, mockLivreApi } from './livre-mock';
import { sampleColors, shoot } from './pixels';
import { encodePng, toDataUri } from './synthetic-icons';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, openStreams } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const SIZE = 96;

type Color = readonly [number, number, number];

/** Anel de uma cor sobre o transparente: o miolo e a faixa de fora não têm tinta nenhuma. */
const ring = (color: Color) =>
  toDataUri(
    encodePng(SIZE, SIZE, (x, y) => {
      const distance = Math.hypot(x + 0.5 - SIZE / 2, y + 0.5 - SIZE / 2) / SIZE;
      return distance > 0.3 && distance < 0.42 ? [...color, 255] : [0, 0, 0, 0];
    }),
  );

/** Moldura quadrada opaca com o miolo vazado: o contorno é de uma cor só. */
const hollowFrame = (color: Color) =>
  toDataUri(
    encodePng(SIZE, SIZE, (x, y) => {
      const edge = Math.min(x, y, SIZE - 1 - x, SIZE - 1 - y);
      return edge < SIZE * 0.2 ? [...color, 255] : [0, 0, 0, 0];
    }),
  );

/** `margin`: se a faixa junto à borda de cima do azulejo também é transparente no desenho. */
const CASES = [
  { name: 'Anel escuro', uri: ring([40, 70, 160]), margin: true },
  { name: 'Anel claro', uri: ring([250, 250, 250]), margin: true },
  { name: 'Moldura vazada', uri: hollowFrame([190, 50, 60]), margin: false },
] as const;

let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  const identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  const livre = await mockLivreApi(context, identity);
  livre.view = livreView({ installed: true, version: '0.1.0' });
  await installFakeEventSource(page);
  identity.loggedIn = true;
  tv.tvs = [
    {
      id: '11111111-1111-4111-8111-111111111111',
      name: 'Sala',
      isDefault: true,
      agentSlug: 'pc-sala',
      kind: 'android',
      online: true,
      capabilities: ['tv.remote', 'tv.kind.android', 'tv.adb', 'tv.livre.v1'],
    },
  ];
  CASES.forEach((item, index) => {
    const shortcut = tv.shortcuts[index];
    shortcut.package = `exemplo.pacote.app${index + 1}`;
    shortcut.tvLabel = item.name;
    shortcut.iconDataUri = item.uri;
  });
});

/** A imagem carregou, foi medida e a tela já foi redesenhada com o ajuste. */
async function waitForArt(tile: Locator) {
  const image = tile.locator('img');
  await expect
    .poll(() =>
      image.evaluate(
        (el) => (el as HTMLImageElement).complete && (el as HTMLImageElement).naturalWidth > 0,
      ),
    )
    .toBe(true);
  await image.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );
}

/**
 * Compara o print com o azulejo à vista e com ele escondido: onde o desenho é transparente os dois têm de ser iguais,
 * porque o que aparece é o que está atrás (botão, linha ou papel de parede), sem placa, cor calculada ou fio.
 */
async function expectSeeThrough(
  page: Page,
  info: TestInfo,
  tile: Locator,
  margin: boolean,
  label: string,
  marginY = 0.5,
) {
  await waitForArt(tile);
  await tile.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' }));
  await settle(page);
  const box = (await tile.boundingBox())!;
  const at = (fx: number, fy: number): [number, number] => [
    box.x + box.width * fx,
    box.y + box.height * fy,
  ];
  const points = [at(0.5, 0.5), at(0.42, 0.5), at(0.58, 0.5), at(0.5, 0.42), at(0.5, 0.58)];
  if (margin) points.push([box.x + box.width / 2, box.y + marginY]);

  const visible = await sampleColors(page, await shoot(page, info), points);
  await tile.evaluate((el) => ((el as HTMLElement).style.visibility = 'hidden'));
  const behind = await sampleColors(page, await shoot(page, info), points);
  await tile.evaluate((el) => ((el as HTMLElement).style.visibility = ''));

  const painted = points
    .map((point, index) => ({ point, shown: visible[index], behind: behind[index] }))
    .filter(({ shown, behind }) => shown.some((value, i) => Math.abs(value - behind[i]) > 6));
  expect.soft(painted, `${label}: há fundo pintado onde o desenho é transparente`).toEqual([]);
}

/** O que identifica o desenho na tela: a mesma imagem, com o mesmo recorte. */
const drawing = (tile: Locator) =>
  tile.locator('img').evaluate((el) => ({
    src: el.getAttribute('src'),
    transform: (el as HTMLElement).style.transform,
  }));

for (const scheme of ['light', 'dark'] as const) {
  test(`icons have no background and match across TV screens (${scheme})`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });

    await page.goto('/tv');
    await expect.poll(() => openStreams(page)).toBe(1);
    await emitSse(page, 'tv.state', tv.state);
    await emitSse(page, 'tv.shortcuts', tv.shortcuts);
    await settle(page);
    const row = page.locator('.shortcuts .shortcut app-tv-app-icon');
    await expect(row).toHaveCount(CASES.length);
    const shortcuts: Awaited<ReturnType<typeof drawing>>[] = [];
    for (const [index, item] of CASES.entries()) {
      await expectSeeThrough(page, info, row.nth(index), item.margin, `${item.name} (atalhos)`);
      shortcuts.push(await drawing(row.nth(index)));
    }

    await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
    await page.getByRole('button', { name: 'Apps da TV' }).click();
    const dialog = page.getByRole('dialog', { name: 'Apps da TV' });
    await expect(dialog).toBeVisible();
    const panel = dialog.locator('.row app-tv-app-icon');
    await expect(panel).toHaveCount(CASES.length);
    for (const [index, item] of CASES.entries()) {
      const tile = panel.nth(index);
      await expectSeeThrough(page, info, tile, item.margin, `${item.name} (painel Apps)`);
      expect(await drawing(tile), `${item.name} (painel Apps)`).toEqual(shortcuts[index]);
    }

    await page.goto('/tv/livre');
    await expect(page.getByRole('heading', { level: 1, name: 'TV Livre' })).toBeVisible();
    await settle(page);
    for (const [index, item] of CASES.entries()) {
      const places = {
        lista: page.locator(`li.app[data-package="exemplo.pacote.app${index + 1}"]`),
        miniatura: page.locator('app-livre-preview li.tile').filter({ hasText: item.name }),
      };
      for (const [where, place] of Object.entries(places)) {
        const tile = place.locator('app-tv-app-icon');
        // A miniatura desenha de propósito um fio de 1 px por dentro do azulejo (`--tile-edge`); o ponto da margem fica
        // logo abaixo dele, ainda antes da tinta do anel (que começa por volta de 2,4 px).
        const marginY = where === 'miniatura' ? 1.65 : 0.5;
        const label = `${item.name} (TV Livre, ${where})`;
        await expectSeeThrough(page, info, tile, item.margin, label, marginY);
        expect(await drawing(tile), `${item.name} (${where})`).toEqual(shortcuts[index]);
      }
    }
  });
}

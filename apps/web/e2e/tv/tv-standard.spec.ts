import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { LivreMock, livreView, mockLivreApi } from './livre-mock';
import {
  MockTv,
  TvMock,
  emitSse,
  installFakeEventSource,
  mockTvApi,
  waitForTvStream,
} from './tv-mock';

// O padrão do DESIGN.md nas telas da TV: o que se lê no estilo (sem navegador) e o que se mede na tela.

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

const TV_DIR = join(process.cwd(), 'src/app/modules/tv');

function stylesheets(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) return stylesheets(path);
    return entry.name.endsWith('.css') ? [path] : [];
  });
}

/** Cada trecho do estilo da TV que casa com `pattern`, com o arquivo, fora dos comentários. */
function found(pattern: RegExp): string[] {
  return stylesheets(TV_DIR).flatMap((file) => {
    const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    return [...css.matchAll(pattern)].map((match) => `${relative(TV_DIR, file)}: ${match[0]}`);
  });
}

test('nenhum movimento da TV tem rebote', () => {
  expect(stylesheets(TV_DIR).length).toBeGreaterThan(20);
  // Uma curva com o segundo ou o quarto número acima de 1 passa do ponto e volta.
  expect(
    found(/cubic-bezier\([^)]*\)/g).filter((line) => {
      const [, y1, , y2] = line.match(/-?[\d.]+(?=\s*[,)])/g)!.map(Number);
      return y1 < 0 || y1 > 1 || y2 < 0 || y2 > 1;
    }),
  ).toEqual([]);
});

test('toda sombra da TV vem dos tokens e nenhuma se anima', () => {
  expect(found(/box-shadow:[^;]*rgb\([^;]*;/g)).toEqual([]);
  expect(found(/transition(?:-property)?:[^;]*box-shadow[^;]*;/g)).toEqual([]);
});

test('o motivo de uma TV indisponível usa a cor de erro do tema', () => {
  expect(found(/var\(--danger\b[^)]*\)/g)).toEqual([]);
});

const ANDROID: MockTv = {
  id: '11111111-1111-4111-8111-111111111111',
  name: 'Casa',
  isDefault: true,
  agentSlug: 'pc-casa',
  kind: 'android',
  online: true,
  capabilities: [
    'tv.remote',
    'tv.kind.android',
    'tv.adb',
    'tv.livre.v1',
    'tv.settings.open.v1',
    'tv.key.INPUT',
    'tv.inputs.v1',
  ],
};

let identity: IdentityMock;
let tv: TvMock;
let livre: LivreMock;

test.describe('na tela', () => {
  test.beforeEach(async ({ context, page }) => {
    identity = await mockIdentityApi(context);
    tv = await mockTvApi(context, identity);
    livre = await mockLivreApi(context, identity);
    await installFakeEventSource(page);
    identity.loggedIn = true;
    tv.tvs = [{ ...ANDROID }];
    await page.emulateMedia({ reducedMotion: 'reduce' });
  });

  async function openTv(page: Page) {
    await page.goto('/tv');
    await waitForTvStream(page, tv);
    await emitSse(page, 'tv.state', tv.state);
    await expect(page.getByRole('button', { name: 'OK', exact: true })).toBeVisible();
  }

  for (const [path, content] of [
    ['/tv/configurar', '.guide'],
    ['/tv/internet', '.guide'],
    ['/tv/livre', '.livre'],
  ]) {
    test(`${path} começa na mesma margem da seta de voltar`, async ({ page }) => {
      livre.view = livreView({ installed: true, isHome: true, version: '0.2.0' });
      await page.goto(path);
      const first = page.locator(`${content} > :first-child`);
      await expect(first).toBeVisible();
      await settle(page);
      const back = await page.getByRole('button', { name: 'Voltar ao Controle' }).boundingBox();
      const inside = await first.boundingBox();
      expect(Math.abs(inside!.x - back!.x)).toBeLessThanOrEqual(1);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    });
  }

  for (const width of [360, 390]) {
    test(`nenhum nome dos botões do menu se parte em duas linhas em ${width} px`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 664 });
      tv.tvs![0].isOwner = true;
      await openTv(page);
      await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
      await expect(page.getByRole('link', { name: 'Compartilhar TV' })).toBeVisible();
      await settle(page);
      // Um nome inteiro tem uma caixa só; partido em duas linhas, tem duas.
      const boxes = await page.locator('.tile span').evaluateAll((spans) =>
        spans.map((span) => {
          const range = document.createRange();
          range.selectNodeContents(span.firstChild!);
          return [span.textContent, range.getClientRects().length];
        }),
      );
      expect(boxes).toContainEqual(['Compartilhar TV', 1]);
      expect(boxes.filter(([, lines]) => lines !== 1)).toEqual([]);
      await expectNoHorizontalScroll(page);
    });
  }

  test('a folha Entradas espera com a forma da lista', async ({ context, page }) => {
    let answer!: () => void;
    const held = new Promise<void>((resolve) => (answer = resolve));
    await context.route('**/api/v1/tv/inputs/**', async (route) => {
      await held;
      await route.fulfill({
        json: { inputs: [{ id: 'a', kind: 'hdmi', number: 1, name: null }], current: null },
      });
    });
    await openTv(page);
    await page.getByRole('button', { name: 'Entradas', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Entradas da TV' });
    await expect(sheet.locator('app-loading-frame .ui-skeleton').first()).toBeVisible();
    await expect(sheet.locator('.ui-spinner')).toHaveCount(0);
    answer();
    await expect(sheet.getByRole('button', { name: 'HDMI 1' })).toBeVisible();
    await expect(sheet.locator('app-loading-frame')).toHaveCount(0);
  });
});

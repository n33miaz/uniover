import { Page } from '@playwright/test';
import { IdentityMock, OWNER, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { TvMock, emitSse, installFakeEventSource, mockTvApi, sseUrls } from './tv-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** Quanto o espaço de cima e o de baixo do anel podem diferir (px de CSS). */
const TOLERANCE = 1.5;

let identity: IdentityMock;
let tv: TvMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  tv = await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
});

async function openTv(page: Page): Promise<void> {
  await page.goto('/entrar');
  await page.getByLabel('E-mail').fill(OWNER.email);
  await page.getByLabel('Senha', { exact: true }).fill(OWNER.password);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/tv');
  await expect.poll(() => sseUrls(page)).toEqual(['/api/v1/tv/events']);
  await emitSse(page, 'tv.state', tv.state);
  await emitSse(page, 'tv.shortcuts', tv.shortcuts);
  await expect(page.locator('app-directional-ring .ring')).toBeVisible();
}

interface Gaps {
  readonly above: number;
  readonly below: number;
  readonly ring: number;
}

/**
 * Espaço visível acima e abaixo do anel: de cima, a base da fileira de atalhos; de baixo, o topo dos botões redondos
 * (o mudo e o Teclado ficam nas laterais e não contam). Em paisagem o anel fica sozinho na coluna da esquerda.
 */
async function gaps(page: Page): Promise<Gaps> {
  return page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const ring = box('app-directional-ring .ring');
    const below = box('app-tv-bottom-keys .round-grid');
    // A base da fileira de atalhos é o topo do palco menos a folga entre os dois blocos do controle.
    const gap = parseFloat(getComputedStyle(document.querySelector('.remote')!).rowGap);
    return {
      above: ring.top - (box('.stage').top - gap),
      below: below.top - ring.bottom,
      ring: ring.height,
    };
  });
}

/** Palco e anel: a sobra de altura do palco é o que o anel pode descer sem ser cortado. */
async function stageAndRing(page: Page) {
  return page.evaluate(() => {
    const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
    const stage = box('.stage');
    const ring = box('app-directional-ring .ring');
    const nudge = parseFloat(
      getComputedStyle(document.querySelector('.remote')!).getPropertyValue('--ring-nudge'),
    );
    const edges = (r: DOMRect) => ({ top: r.top, bottom: r.bottom, height: r.height });
    return { stage: edges(stage), ring: edges(ring), nudge };
  });
}

/** O diâmetro do anel com a regra de antes da centralização (o maior quadrado que cabe no palco, até 480 px). */
async function sizeWithOldRule(page: Page): Promise<number> {
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('.panel { --tv-ring: min(100cqi - 4px, 100cqb, 480px) !important; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });
  return page
    .locator('app-directional-ring .ring')
    .evaluate((el) => el.getBoundingClientRect().width);
}

test.describe('o anel do controle', () => {
  test('a cor da seta aparece e some rápido', async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
    await openTv(page);
    const up = page.locator('app-directional-ring .seg.up');
    const duration = () => up.evaluate((el) => getComputedStyle(el, '::before').transitionDuration);
    // Parada: esmaece em 180 ms (opacidade) e volta ao tamanho de saída sem demora.
    expect(await duration()).toBe('0.18s, 0s');
    const box = (await up.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + 24);
    await page.mouse.down();
    // Pressionada: a cor aparece em 60 ms e cresce em 120 ms.
    await expect.poll(duration).toBe('0.06s, 0.12s');
    // Os tempos vêm das ligações do componente, não do valor padrão do CSS.
    const bound = await page
      .locator('app-directional-ring')
      .evaluate((el) => [
        el.style.getPropertyValue('--arrow-show-ms'),
        el.style.getPropertyValue('--arrow-grow-ms'),
      ]);
    expect(bound).toEqual(['60ms', '120ms']);
    await page.mouse.up();
  });
  test('não muda de tamanho para ficar no meio', async ({ page }) => {
    await openTv(page);
    const current = (await gaps(page)).ring;
    expect(current, 'o diâmetro de antes da centralização').toBeCloseTo(
      await sizeWithOldRule(page),
      0,
    );
  });

  test('com folga no palco tem o mesmo espaço acima e abaixo; sem folga, fica inteiro no palco', async ({
    page,
  }) => {
    await openTv(page);
    const { above, below, ring } = await gaps(page);
    const { stage, ring: box, nudge } = await stageAndRing(page);
    test.info().annotations.push({
      type: 'medida',
      description: `acima ${above.toFixed(1)} px, abaixo ${below.toFixed(1)} px, anel ${ring.toFixed(1)} px`,
    });
    expect(box.top, 'o anel não sai por cima do palco').toBeGreaterThanOrEqual(stage.top - 0.5);
    expect(box.bottom, 'o anel não sai por baixo do palco').toBeLessThanOrEqual(stage.bottom + 0.5);
    if (stage.height - ring >= 2 * nudge) {
      expect(
        Math.abs(above - below),
        `acima ${above.toFixed(1)}, abaixo ${below.toFixed(1)}, anel ${ring.toFixed(1)}`,
      ).toBeLessThanOrEqual(TOLERANCE);
    }
  });

  test('deitado o anel fica no meio da coluna dele, sem descer', async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await openTv(page);
    const { stage, ring, nudge } = await stageAndRing(page);
    expect(nudge).toBe(0);
    expect(Math.abs(ring.top - stage.top - (stage.bottom - ring.bottom))).toBeLessThanOrEqual(
      TOLERANCE,
    );
  });

  test('no tablet o anel para em 360 px e fica no meio do vazio', async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await openTv(page);
    const { above, below, ring } = await gaps(page);
    expect(ring).toBeLessThanOrEqual(360.5);
    expect(
      Math.abs(above - below),
      `acima ${above.toFixed(1)}, abaixo ${below.toFixed(1)}`,
    ).toBeLessThanOrEqual(TOLERANCE);
  });
});

/** Como o navegador mostra um alvo: realce do toque, contorno do próprio botão e do desenho dentro dele. */
async function look(page: Page, selector: string) {
  return page.evaluate((sel) => {
    const element = document.querySelector<HTMLElement>(sel)!;
    const paint = (color: string) => {
      const probe = document.createElement('i');
      probe.style.color = color;
      document.body.append(probe);
      const value = getComputedStyle(probe).color;
      probe.remove();
      return value;
    };
    const accent = paint(getComputedStyle(element).getPropertyValue('--a-accent').trim());
    const outlines = [element, ...Array.from(element.querySelectorAll<HTMLElement>('*'))]
      .map((node) => getComputedStyle(node))
      .filter((style) => style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0)
      .map((style) => style.outlineColor);
    const computed = getComputedStyle(element);
    return {
      focused: document.activeElement === element,
      outlines,
      accent,
      tapHighlightKnown: CSS.supports('-webkit-tap-highlight-color', 'transparent'),
      tapHighlight: computed.getPropertyValue('-webkit-tap-highlight-color'),
      callout: getComputedStyle(document.body).getPropertyValue('-webkit-touch-callout'),
      selected: window.getSelection()?.toString() ?? '',
    };
  }, selector);
}

test.describe('o anel e o ponto de estado sem o realce azul do navegador', () => {
  const targets = [
    ['a seta de cima', 'app-directional-ring button[aria-label="Para cima"]'],
    ['o OK', 'app-directional-ring .ok'],
    ['o ponto de estado', 'app-status-indicator .trigger'],
  ] as const;

  for (const [name, selector] of targets) {
    test(`${name}: toque e toque longo sem realce; foco do teclado na cor da paleta`, async ({
      page,
    }) => {
      await openTv(page);
      const target = page.locator(selector);

      const box = (await target.boundingBox())!;
      // A seta é um setor do anel inteiro: o meio dele é o OK, então o dedo vai perto da borda de cima.
      const spot = { x: box.width / 2, y: selector.includes('Para cima') ? 24 : box.height / 2 };
      await target.tap({ position: spot });
      let seen = await look(page, selector);
      expect(seen.outlines, 'o toque não desenha contorno').toEqual([]);
      if (seen.tapHighlightKnown)
        expect(seen.tapHighlight).toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
      // O painel do ponto fecha com outro toque (o Esc é teclado e mostra o foco de propósito).
      if (name === 'o ponto de estado') await target.tap({ position: spot });

      await page.mouse.move(box.x + spot.x, box.y + spot.y);
      await page.mouse.down();
      await page.waitForTimeout(700);
      await page.mouse.up();
      seen = await look(page, selector);
      expect(seen.selected, 'o toque longo não seleciona texto').toBe('');
      expect(seen.outlines, 'o toque longo não desenha contorno').toEqual([]);
      if (seen.callout) expect(seen.callout).toBe('none');
      if (name === 'o ponto de estado') await target.tap({ position: spot });

      await page.locator('body').click({ position: { x: 1, y: 1 } });
      await target.evaluate((el) => (el as HTMLElement).blur());
      await page.keyboard.press('Shift+Tab');
      await page.keyboard.press('Tab');
      await target.focus();
      seen = await look(page, selector);
      expect(seen.focused).toBe(true);
      expect(seen.outlines.length, 'o foco do teclado aparece').toBeGreaterThan(0);
      for (const color of seen.outlines)
        expect(color, 'o contorno é a cor da paleta').toBe(seen.accent);
    });
  }
});

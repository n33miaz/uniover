import { join } from 'node:path';
import { Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import { expectNoA11yViolations, settle, smallTargets } from '../screens/screen-helpers';
import { bottomKey, openKeys } from './pc-keys';
import { openPc } from './pc-open';
import { PcMock, READY } from './pc-mock';
import { SHOTS, arm, closeKeys, openGroup, hiddenControls, mockPcHouse } from './pc-page';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  pc = await mockPcHouse(context, page);
});

test.describe('Mídia', () => {
  const mode = (page: Page, name: string) => page.getByRole('tab', { name, exact: true });
  const media = () => pc.sent('/media');
  const MORE = 'Mais Controles do Vídeo';

  test('toca, pausa, muda a faixa, ajusta o volume, para e abre um favorito do PC', async ({
    page,
  }) => {
    await openPc(page, '/pc/midia');
    await expect(mode(page, 'Tocar')).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Tocar ou pausar' }).click();
    await page.getByRole('button', { name: 'Próxima faixa' }).click();
    await page.getByRole('button', { name: 'Aumentar o volume' }).click();
    await page.getByRole('button', { name: 'Mudo' }).click();
    await openGroup(page, MORE);
    await page.getByRole('button', { name: 'Parar' }).click();
    await expect
      .poll(() => media().map((body) => body['action']))
      .toEqual(['PLAY_PAUSE', 'NEXT', 'VOLUME_UP', 'MUTE', 'STOP']);

    await expect(page.locator('.app .name')).toHaveText(['Navegador', 'Notas']);
    await page.getByRole('button', { name: 'Notas' }).click();
    await expect.poll(() => pc.sent('/apps/notas/launch').length).toBe(1);
  });

  test('sem favoritos a seção nem aparece', async ({ page }) => {
    pc.status = { ...pc.status, apps: [] };
    await openPc(page, '/pc/midia');
    await expect(page.getByRole('heading', { name: 'Abrir no PC' })).toHaveCount(0);
  });

  test('os favoritos formam uma grade de três colunas e valem em todos os modos', async ({
    page,
  }) => {
    pc.status = {
      ...pc.status,
      apps: ['Navegador', 'Notas', 'Planilha', 'Slides do Trabalho'].map((label, i) => ({
        id: `app${i}`,
        label,
      })),
    };
    await openPc(page, '/pc/midia');
    const tiles = page.locator('.app');
    await expect(tiles).toHaveCount(4);
    const boxes = await tiles.evaluateAll((items) =>
      items.map((item) => {
        const box = item.getBoundingClientRect();
        return { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width) };
      }),
    );
    expect(new Set(boxes.slice(0, 3).map((box) => box.y)).size).toBe(1);
    expect(boxes[3].y).toBeGreaterThan(boxes[0].y);
    expect(new Set(boxes.slice(0, 3).map((box) => box.width)).size).toBe(1);
    await mode(page, 'Slides').click();
    await expect(tiles).toHaveCount(4);
  });

  test('os saltos e os outros controles do vídeo mandam as teclas do player, e o aviso some', async ({
    page,
  }) => {
    await openPc(page, '/pc/midia');
    await expect(page.getByText('O player precisa estar em foco.')).toBeVisible();
    await page.getByRole('button', { name: 'Voltar 10 segundos' }).click();
    await page.getByRole('button', { name: 'Avançar 10 segundos' }).click();
    await openGroup(page, MORE);
    for (const name of [
      'Tocar com Espaço',
      'Voltar 5 s',
      'Avançar 5 s',
      'Tela Cheia do Vídeo',
      'Legendas',
      'Volume + do Player',
      'Volume − do Player',
      'Mudo do Player',
    ]) {
      await page.getByRole('button', { name, exact: true }).click();
    }
    await expect
      .poll(() => pc.sent('/key').map((body) => body['key']))
      .toEqual(['J', 'L', 'SPACE', 'LEFT', 'RIGHT', 'F', 'C', 'UP', 'DOWN', 'M']);
    await expect(page.getByText('O player precisa estar em foco.')).toHaveCount(0);
    // O mudo do PC vai pelos comandos de mídia, não pelas teclas do player.
    await page.getByRole('button', { name: 'Mudo', exact: true }).click();
    await expect.poll(() => media()).toEqual([{ action: 'MUTE' }]);
    // E o aviso não volta ao reabrir a tela.
    await openPc(page, '/pc/midia');
    await expect(page.getByRole('button', { name: 'Voltar 10 segundos' })).toBeVisible();
    await expect(page.getByText('O player precisa estar em foco.')).toHaveCount(0);
  });

  test('uma tecla armada no mouse não vira Ctrl+J na Mídia', async ({ page }) => {
    await openPc(page);
    await openKeys(page);
    await arm(page, 'Ctrl');
    await expect(page.locator('.armed')).toContainText('Ctrl');
    await closeKeys(page);
    await bottomKey(page, 'media').click();
    await page.getByRole('button', { name: 'Voltar 10 segundos' }).click();
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'J' }]);
  });

  test('as teclas da Mídia levam o número de ordem, como as outras entradas', async ({ page }) => {
    await openPc(page, '/pc/midia');
    await page.getByRole('button', { name: 'Próxima faixa' }).click();
    await page.getByRole('button', { name: 'Voltar 10 segundos' }).click();
    await page.getByRole('button', { name: 'Avançar 10 segundos' }).click();
    await expect.poll(() => pc.sent('/key').length).toBe(2);
    const numbers = [...pc.seqs('/media'), ...pc.seqs('/key')];
    expect(numbers.every((value) => typeof value === 'number')).toBe(true);
    // Um contador só para a mídia e as teclas: sem repetir e crescente na ordem em que a pessoa tocou.
    expect([...numbers].sort((a, b) => Number(a) - Number(b))).toEqual(numbers);
    expect(new Set(numbers).size).toBe(3);
  });

  test('arrastar a faixa do volume manda passos em pedidos de até dez, para o lado do dedo', async ({
    page,
  }) => {
    await openPc(page, '/pc/midia');
    const strip = page.locator('.strip');
    const box = (await strip.boundingBox())!;
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + 40, y);
    await page.mouse.down();
    for (let step = 1; step <= 20; step++) await page.mouse.move(box.x + 40 + step * 8, y);
    await expect(page.locator('.strip.dragging')).toBeVisible();
    await page.mouse.up();
    await expect(page.locator('.strip.dragging')).toHaveCount(0);
    await expect.poll(() => media().length).toBeGreaterThan(0);
    const total = () => media().reduce((sum, body) => sum + Number(body['steps'] ?? 1), 0);
    // 160 px de arrasto a 7 px por passo são 22 passos; o que ainda esperava quando o dedo saiu vale no máximo 10, então
    // com a rede lenta saem menos, nunca mais.
    await expect.poll(total).toBeGreaterThanOrEqual(12);
    expect(total()).toBeLessThanOrEqual(22);
    expect(media().every((body) => body['action'] === 'VOLUME_UP')).toBe(true);
    expect(Math.max(...media().map((body) => Number(body['steps'] ?? 1)))).toBeLessThanOrEqual(10);
    // Para a esquerda desce. Parte do lado direito da faixa: em 390 px ela tem menos de 200 px, e depois dela vem o "+".
    const right = box.x + box.width - 30;
    await page.mouse.move(right, y);
    await page.mouse.down();
    await page.mouse.move(right - 70, y, { steps: 5 });
    await page.mouse.up();
    await expect
      .poll(() => media().filter((body) => body['action'] === 'VOLUME_DOWN').length)
      .toBeGreaterThan(0);
  });

  test('os Slides: anterior e próximo são metades da tela, e iniciar, encerrar e tela preta mandam as teclas', async ({
    page,
  }) => {
    await openPc(page, '/pc/midia');
    await mode(page, 'Slides').click();
    await expect(page.getByRole('button', { name: 'Mudo' })).toHaveCount(0);
    const previous = (await page.locator('.half[data-action="previous"]').boundingBox())!;
    const next = (await page.locator('.half[data-action="next"]').boundingBox())!;
    expect(Math.abs(previous.width - next.width)).toBeLessThan(1);
    expect(previous.height).toBeGreaterThanOrEqual(120);
    await page.getByRole('button', { name: 'Próximo' }).click();
    await page.getByRole('button', { name: 'Anterior' }).click();
    await page.locator('[data-shortcut="slides-start"]').click();
    await page.locator('[data-shortcut="slides-here"]').click();
    await page.locator('[data-shortcut="slides-black"]').click();
    await page.locator('[data-shortcut="slides-end"]').click();
    await expect
      .poll(() => pc.sent('/key'))
      .toEqual([
        { key: 'RIGHT' },
        { key: 'LEFT' },
        { key: 'F5' },
        { key: 'F5', modifiers: ['SHIFT'] },
        { key: 'B' },
        { key: 'ESCAPE' },
      ]);
  });

  test('nos Slides, deslizar para os lados troca de slide uma vez só', async ({ page }) => {
    await openPc(page, '/pc/midia');
    await mode(page, 'Slides').click();
    const nav = (await page.locator('.nav').boundingBox())!;
    const y = nav.y + nav.height / 2;
    await page.mouse.move(nav.x + nav.width - 40, y);
    await page.mouse.down();
    await page.mouse.move(nav.x + 40, y, { steps: 6 });
    await page.mouse.up();
    await page.mouse.move(nav.x + 40, y);
    await page.mouse.down();
    await page.mouse.move(nav.x + nav.width - 40, y, { steps: 6 });
    await page.mouse.up();
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'RIGHT' }, { key: 'LEFT' }]);
  });

  test.describe('ir ao slide', () => {
    test('com pc.key.v2 manda os dígitos e o Enter, em ordem', async ({ page }) => {
      pc.status = { ...READY, apps: [...READY.apps], capabilities: ['pc.key.v2'] };
      await openPc(page, '/pc/midia');
      await mode(page, 'Slides').click();
      await page.getByRole('textbox', { name: 'Número do slide' }).fill('12');
      await page.getByRole('button', { name: 'Ir ao Slide' }).click();
      await expect
        .poll(() => pc.sent('/key'))
        .toEqual([{ key: 'D1' }, { key: 'D2' }, { key: 'ENTER' }]);
      await page.getByRole('textbox', { name: 'Número do slide' }).fill('0');
      await page.getByRole('button', { name: 'Ir ao Slide' }).click();
      await expect(page.getByRole('alert')).toContainText('de 1 a 999');
      expect(pc.sent('/key')).toHaveLength(3);
    });

    test('num agente antigo a linha nem aparece', async ({ page }) => {
      await openPc(page, '/pc/midia');
      await mode(page, 'Slides').click();
      await expect(page.getByRole('textbox', { name: 'Número do slide' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Ir ao Slide' })).toHaveCount(0);
    });
  });

  test('o cronômetro dos Slides conta no aparelho e não manda nada ao PC', async ({ page }) => {
    await openPc(page, '/pc/midia');
    await mode(page, 'Slides').click();
    await expect(page.getByRole('timer')).toHaveText('00:00');
    await page.getByRole('button', { name: 'Iniciar cronômetro' }).click();
    await expect(page.getByRole('timer')).toHaveText(/^00:0[1-9]$/, { timeout: 4_000 });
    await page.getByRole('button', { name: 'Pausar cronômetro' }).click();
    await page.getByRole('button', { name: 'Zerar cronômetro' }).click();
    await expect(page.getByRole('timer')).toHaveText('00:00');
    expect(pc.sent('/key')).toEqual([]);
    expect(media()).toEqual([]);
  });

  for (const name of ['Tocar', 'Slides']) {
    test(`${name}: cabe na tela, sem controle atrás da barra de abas e sem falha de acessibilidade`, async ({
      page,
    }) => {
      pc.status = { ...READY, apps: [...READY.apps], capabilities: ['pc.key.v2'] };
      await openPc(page, '/pc/midia');
      await mode(page, name).click();
      await expect(mode(page, name)).toHaveAttribute('aria-selected', 'true');
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
      // Os favoritos ficam embaixo e a página rola até eles; tudo o que vem antes cabe sem rolar.
      expect(await hiddenControls(page, 'app-pc-favorites')).toEqual([]);
    });
  }

  test('Tocar com faixa, volume e o grupo aberto: cabe em 320 px, com alvos de 44 px e sem falha de acessibilidade', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 664 });
    pc.status = {
      ...READY,
      capabilities: ['pc.key.v2', 'pc.volume.v1', 'pc.media.state.v1'],
      volume: { level: 40, muted: false },
    };
    await page.route('**/api/v1/pc/now-playing**', (route) =>
      route.fulfill({
        json: {
          status: 'playing',
          title: 'Uma Faixa de Nome Bem Comprido Para Caber',
          artist: 'Banda Exemplo',
          app: 'Player.exe',
        },
      }),
    );
    await openPc(page, '/pc/midia');
    await expect(page.locator('app-pc-now-playing .title')).toBeVisible();
    await openGroup(page, MORE);
    await settle(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    const row = await page
      .locator('app-pc-transport button')
      .evaluateAll((keys) => keys.map((key) => key.getBoundingClientRect().toJSON()));
    expect(row).toHaveLength(5);
    for (const [at, box] of row.entries()) {
      if (at > 0) expect(box.left).toBeGreaterThanOrEqual(row[at - 1].right);
    }
  });

  test('prints dos modos da Mídia', async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: 'light' });
    pc.status = { ...READY, apps: [...READY.apps], capabilities: ['pc.key.v2'] };
    await openPc(page, '/pc/midia');
    await screenshot(page, join(SHOTS, `pc-midia-tocar-${info.project.name}.png`));
    await openGroup(page, MORE);
    await settle(page);
    await screenshot(page, join(SHOTS, `pc-midia-mais-controles-${info.project.name}.png`));
    await mode(page, 'Slides').click();
    await expect(page.getByRole('button', { name: 'Próximo' })).toBeVisible();
    await settle(page);
    await screenshot(page, join(SHOTS, `pc-midia-slides-${info.project.name}.png`));
  });
});

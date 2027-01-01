import { join } from 'node:path';
import { type Locator, Page } from '@playwright/test';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import {
  afterFrames,
  expectNoA11yViolations,
  settle,
  smallTargets,
} from '../screens/screen-helpers';
import { fingers, padCenter, tap } from './pc-fingers';
import { trackPosts } from './in-flight';
import { bottomKey, openKeys } from './pc-keys';
import { openPc, status } from './pc-open';
import { PcMock, READY } from './pc-mock';
import {
  SHOTS,
  arm,
  openRemotes,
  closeKeys,
  openGroup,
  pinOnly,
  longPress,
  hiddenControls,
  mockPcHouse,
} from './pc-page';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  pc = await mockPcHouse(context, page);
});

/** Liga os botões Esquerdo, Arrastar e Direito pelos ajustes (vêm desligados). */
async function turnOnClickButtons(page: Page) {
  await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
  const sheet = page.getByRole('dialog', { name: 'Ajustes' });
  await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
  await sheet.getByRole('switch', { name: 'Botões de clique' }).check();
  await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(sheet).toHaveCount(0);
}

test.describe('Mouse', () => {
  test('um dedo move o ponteiro, um toque clica e os botões (quando ligados) fazem o mesmo', async ({
    page,
  }) => {
    await openPc(page);
    await expect(page.getByRole('button', { name: 'Esquerdo' })).toHaveCount(0);
    const { x, y } = await padCenter(page);

    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 6; step++) await page.mouse.move(x + step * 12, y + step * 4);
    await page.mouse.up();
    // Os movimentos se somam em poucos pedidos (um em voo por vez): espera o total chegar, não o primeiro pedido.
    const moved = () =>
      pc
        .sent('/pointer')
        .reduce(
          (sum, body) => ({ dx: sum.dx + Number(body['dx']), dy: sum.dy + Number(body['dy']) }),
          { dx: 0, dy: 0 },
        );
    // Acelerado: anda pelo menos o que o dedo andou, e para o lado certo.
    await expect.poll(() => moved().dx).toBeGreaterThanOrEqual(72);
    expect(moved().dy).toBeGreaterThanOrEqual(24);
    expect(pc.sent('/click')).toEqual([]);

    await tap(page, x, y);
    await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT' }]);

    await turnOnClickButtons(page);
    await page.getByRole('button', { name: 'Direito' }).click();
    await page.getByRole('button', { name: 'Esquerdo' }).click();
    await expect
      .poll(() => pc.sent('/click').map((body) => body['button']))
      .toEqual(['LEFT', 'RIGHT', 'LEFT']);
  });

  test('Arrastar segura o botão esquerdo até soltar', async ({ page }) => {
    await openPc(page);
    await turnOnClickButtons(page);
    const drag = page.getByRole('button', { name: 'Arrastar' });
    await drag.click();
    await expect(drag).toHaveAttribute('aria-pressed', 'true');
    await drag.click();
    await expect(drag).toHaveAttribute('aria-pressed', 'false');
    expect(pc.sent('/click')).toEqual([
      { button: 'LEFT', action: 'DOWN' },
      { button: 'LEFT', action: 'UP' },
    ]);
  });

  test('um dedo parado segura o botão esquerdo e tirar o dedo solta, sem clique', async ({
    page,
  }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    await longPress(page, x, y);
    // O aviso é forte e inconfundível: contorno cheio e a palavra, não só uma cor.
    await expect(page.locator('.pad.holding')).toBeVisible();
    await expect(page.getByText('Arrastando', { exact: true })).toBeVisible();
    expect(pc.sent('/click')).toEqual([{ button: 'LEFT', action: 'DOWN' }]);
    await page.mouse.move(x + 60, y + 20, { steps: 4 });
    await page.mouse.up();
    await expect(page.locator('.pad.holding')).toHaveCount(0);
    expect(pc.sent('/click')).toEqual([
      { button: 'LEFT', action: 'DOWN' },
      { button: 'LEFT', action: 'UP' },
    ]);
    await expect.poll(() => pc.sent('/pointer').length).toBeGreaterThan(0);
  });

  test('esconder a página com o botão apertado solta o botão (pagehide)', async ({ page }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    await longPress(page, x, y);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect
      .poll(() => pc.sent('/click'))
      .toEqual([
        { button: 'LEFT', action: 'DOWN' },
        { button: 'LEFT', action: 'UP' },
      ]);
    // O dedo ainda está na tela: a superfície segue dizendo que arrasta até ele sair.
    await page.mouse.up();
    await expect(page.locator('.pad.holding')).toHaveCount(0);
  });

  test('ir para o segundo plano com o botão apertado também solta', async ({ page }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    await longPress(page, x, y);
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect
      .poll(() => pc.sent('/click').map((body) => body['action']))
      .toEqual(['DOWN', 'UP']);
    await page.mouse.up();
    await expect(page.locator('.pad.holding')).toHaveCount(0);
  });

  test('sair do mouse com o botão apertado solta o botão', async ({ page }) => {
    await openPc(page);
    await turnOnClickButtons(page);
    await page.getByRole('button', { name: 'Arrastar' }).click();
    await expect(page.getByRole('button', { name: 'Arrastar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await openRemotes(page);
    await expect
      .poll(() => pc.sent('/click').map((body) => body['action']))
      .toEqual(['DOWN', 'UP']);
  });

  test('se o aperto do botão falha, um soltar vai logo em seguida e nada fica apertado', async ({
    page,
  }) => {
    await openPc(page);
    // Só o aperto falha: o soltar tem de passar, e é isso que prova que nada ficou apertado.
    pc.commandFailure = { status: 504, kind: 'timeout' };
    pc.failOnly = (request) => request.body?.['action'] === 'DOWN';
    const { x, y } = await padCenter(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await expect
      .poll(() => pc.sent('/click').map((body) => body['action']))
      .toEqual(['DOWN', 'UP']);
    await page.mouse.up();
    await expect(page.locator('.pad.holding')).toHaveCount(0);
    // O soltar passou (só o aperto falhou): a página ao esconder não tem mais nada a soltar, então nenhum pedido novo sai.
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    // Prova de ausência: um soltar sairia na hora do pagehide (sem timer); a janela só cobre a ida até o simulador.
    await page.waitForTimeout(300);
    expect(pc.sent('/click').map((body) => body['action'])).toEqual(['DOWN', 'UP']);
    await expect(page.getByRole('alert')).toContainText('O PC não respondeu a tempo.');
  });

  test('os ajustes mudam a sensibilidade e ficam guardados neste aparelho', async ({
    page,
  }, info) => {
    await openPc(page);
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const sheet = page.getByRole('dialog', { name: 'Ajustes' });
    await expect(sheet).toBeVisible();
    // Um toque no botão do touchpad chega à sensibilidade: um controle deslizante de 1 a 7, no meio por padrão.
    const pointerLevel = sheet.getByRole('slider', { name: 'Sensibilidade' });
    await expect(pointerLevel).toHaveValue('4');
    await pointerLevel.fill('6');
    await page.emulateMedia({ colorScheme: 'dark' });
    await screenshot(page, join(SHOTS, `pc-sensibilidade-${info.project.name}.png`));
    await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
    await sheet.getByRole('switch', { name: 'Inverter rolagem' }).check();
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(sheet).toHaveCount(0);

    const { x, y } = await padCenter(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    for (let step = 1; step <= 6; step++) await page.mouse.move(x + step * 12, y);
    await page.mouse.up();
    const total = () => pc.sent('/pointer').reduce((sum, body) => sum + Number(body['dx']), 0);
    // 72 px do dedo com ganho 1,6 (a sobra fracionária fica para o passo seguinte).
    await expect.poll(total).toBeGreaterThanOrEqual(113);
    expect(total()).toBeLessThanOrEqual(116);

    await page.reload();
    await expect(status(page)).toHaveText('Conectado');
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const again = page.getByRole('dialog', { name: 'Ajustes' });
    await expect(again.getByRole('slider', { name: 'Sensibilidade' })).toHaveValue('6');
    await again.getByRole('button', { name: 'Mais Ajustes' }).click();
    await expect(again.getByRole('switch', { name: 'Inverter rolagem' })).toBeChecked();
  });

  test('cabe na tela, sem rolagem lateral, alvos de 44 px e sem falha de acessibilidade', async ({
    page,
  }) => {
    pc.status = { ...READY, apps: [...READY.apps], capabilities: ['pc.clipboard.v1'] };
    await openPc(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await expect(page.locator('app-pc-bottom-keys .key .label')).toHaveText([
      'Teclado',
      'Setas',
      'Atalhos',
      'Mídia',
      'Transferência',
    ]);
  });

  test('the bottom keys open over the page, stay lit until closed and never change the address', async ({
    page,
  }) => {
    pc.status = { ...READY, apps: [...READY.apps], capabilities: ['pc.clipboard.v1'] };
    await openPc(page);
    for (const [key, name] of [
      ['shortcuts', 'Atalhos'],
      ['media', 'Mídia'],
      ['clipboard', 'Área de Transferência'],
    ] as const) {
      await bottomKey(page, key).click();
      const sheet = page.getByRole('dialog', { name, exact: true });
      await expect(sheet).toBeVisible();
      await expect(page).toHaveURL(/\/pc\/?$/);
      await expect(bottomKey(page, key)).toHaveClass(/\bopen\b/);
      await settle(page);
      await expectNoA11yViolations(page);
      await page.keyboard.press('Escape');
      await expect(sheet).toHaveCount(0);
      await expect(bottomKey(page, key)).not.toHaveClass(/\bopen\b/);
    }
    await expect(page.locator('app-pc-mouse-page .pad')).toBeVisible();
  });

  test('em 360 px de largura as sete teclas rápidas têm 44 px e não se encostam', async ({
    page,
  }, info) => {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.emulateMedia({ colorScheme: 'dark' });
    await openPc(page);
    await openKeys(page);
    const bar = page.getByRole('group', { name: 'Teclas rápidas', exact: true });
    const boxes = await bar.evaluate((el) =>
      [...el.children].map((key) => {
        const r = key.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width, height: r.height };
      }),
    );
    expect(boxes).toHaveLength(7);
    for (const box of boxes) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    for (let i = 1; i < boxes.length; i++) {
      expect(boxes[i].left - boxes[i - 1].right).toBeGreaterThanOrEqual(2);
    }
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await screenshot(page, join(SHOTS, `pc-keys-360-${info.project.name}.png`));
  });

  test('print do Mouse', async ({ page }, info) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await openPc(page);
    await screenshot(page, join(SHOTS, `pc-mouse-${info.project.name}.png`));
  });
});

/** Simula o aviso "Nova versão disponível" (que mora fora do módulo e empurra a página): uma faixa de 60 px no topo. */
async function pushPageDown(page: Page, height = 60) {
  await page.evaluate((px) => {
    const banner = document.createElement('div');
    banner.id = 'fake-update-banner';
    banner.style.height = `${px}px`;
    document.body.prepend(banner);
  }, height);
  // A medida acontece no próximo quadro depois do aviso do corpo da página.
  await afterFrames(page, 3);
}

test.describe('largura em tablet', () => {
  test('as abas de teclas param em 40 rem e ficam no meio; o celular e a tela do mouse seguem com a largura toda', async ({
    page,
  }) => {
    const widths = async () => {
      const box = (await page.locator('.pc').boundingBox())!;
      return { width: box.width, centre: box.x + box.width / 2 };
    };
    await page.setViewportSize({ width: 820, height: 1180 });
    await openPc(page, '/pc/midia');
    const media = await widths();
    expect(media.width).toBeLessThanOrEqual(640.5);
    expect(media.width).toBeGreaterThan(300);
    expect(Math.abs(media.centre - 410), 'a coluna fica no meio da tela').toBeLessThanOrEqual(1);
    await expectNoHorizontalScroll(page);

    // A tela do mouse é a superfície: vale cada pixel, também em tablet.
    await openPc(page, '/pc');
    expect((await widths()).width).toBeGreaterThan(700);

    // No celular nenhuma coluna de 40 rem cabe: o conteúdo toma a largura útil, como antes.
    await page.setViewportSize({ width: 390, height: 664 });
    await openPc(page, '/pc/midia');
    const phone = await widths();
    expect(phone.width).toBeGreaterThan(330);
    expect(phone.width).toBeLessThanOrEqual(390);
  });
});

test.describe('Tela do mouse', () => {
  test('a superfície ocupa o que sobra e nenhum controle fica atrás das teclas de baixo', async ({
    page,
  }) => {
    await openPc(page);
    const pad = async () => (await page.locator('.pad').boundingBox())!;
    const barBottom = async () => (await pad()).y + (await pad()).height;
    const tabsTop = async () => (await page.locator('app-pc-bottom-keys').boundingBox())!.y;

    // Sem o aviso de versão: pelo menos 400 px de superfície no celular compacto (390x664 mede 414 px com o cabeçalho
    // próprio, a troca Mouse ou Tela e as teclas de baixo).
    const full = (await pad()).height;
    expect(full).toBeGreaterThanOrEqual(400);
    expect(await hiddenControls(page)).toEqual([]);
    expect(await barBottom()).toBeLessThanOrEqual((await tabsTop()) + 0.5);

    // Com o aviso aberto: a superfície cede exatamente a altura dele, a barra de ações inteira à vista e sem rolagem a mais.
    await pushPageDown(page);
    expect((await pad()).height).toBeCloseTo(full - 60, 0);
    expect((await pad()).height).toBeGreaterThanOrEqual(340);
    expect(await hiddenControls(page)).toEqual([]);
    expect(await barBottom()).toBeLessThanOrEqual((await tabsTop()) + 0.5);
    // A superfície acompanha a janela: não passa do que cabe nem encolhe à toa quando o aviso some.
    await page.evaluate(() => document.getElementById('fake-update-banner')?.remove());
    await afterFrames(page, 3);
    expect((await pad()).height).toBeCloseTo(full, 0);
    expect(await hiddenControls(page)).toEqual([]);
  });

  test('o ponto de estado não cobre nenhum controle em nenhuma aba', async ({ page }) => {
    for (const route of ['/pc', '/pc/atalhos', '/pc/midia', '/pc/controles', '/pc/energia']) {
      await openPc(page, route);
      const covered = await page.evaluate(() => {
        const dot = document.querySelector('.status app-status-dot')!.getBoundingClientRect();
        const hits: string[] = [];
        for (const element of document.querySelectorAll<HTMLElement>(
          'app-pc-page button, app-pc-page a',
        )) {
          const box = element.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) continue;
          const overlaps =
            dot.left < box.right &&
            dot.right > box.left &&
            dot.top < box.bottom &&
            dot.bottom > box.top;
          if (overlaps)
            hits.push(element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '');
        }
        return hits;
      });
      expect(covered, route).toEqual([]);
    }
  });

  test('os sete botões da barra cabem lado a lado e têm 44 px', async ({ page }) => {
    await openPc(page);
    await openKeys(page);
    const buttons = page.locator('app-pc-action-bar .bar button');
    await expect(buttons).toHaveCount(7);
    for (const box of await buttons.evaluateAll((nodes) =>
      nodes.map((node) => node.getBoundingClientRect().toJSON()),
    )) {
      expect(box.width).toBeGreaterThanOrEqual(43.5);
      expect(box.height).toBeGreaterThanOrEqual(43.5);
      expect(box.right).toBeLessThanOrEqual((page.viewportSize()?.width ?? 0) + 0.5);
    }
  });

  test('Enter, apagar, Esc e Tab saem da própria tela do mouse', async ({ page }) => {
    await openPc(page);
    await openKeys(page);
    await page.getByRole('button', { name: 'Enter', exact: true }).click();
    await page.getByRole('button', { name: 'Apagar', exact: true }).click();
    await page.getByRole('button', { name: 'Esc (Escape)', exact: true }).click();
    await page.getByRole('button', { name: 'Tab', exact: true }).click();
    await expect
      .poll(() => pc.sent('/key'))
      .toEqual([{ key: 'ENTER' }, { key: 'BACKSPACE' }, { key: 'ESCAPE' }, { key: 'TAB' }]);
  });

  test('segurar apagar repete, e soltar para (nunca fica apagando)', async ({ page }) => {
    const posts = trackPosts(page, pc);
    await openPc(page);
    await openKeys(page);
    const erase = page.getByRole('button', { name: 'Apagar', exact: true });
    const box = (await erase.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await expect.poll(() => pc.sent('/key').length).toBeGreaterThanOrEqual(3);
    await page.mouse.up();
    // Passado o que já estava a caminho, nada mais sai.
    await posts.landed('/key');
    const settled = pc.sent('/key').length;
    // Prova de ausência: a repetição roda a cada BATCH_EVERY_MS (120 ms); três rodadas sem pedido novo bastam.
    await page.waitForTimeout(360);
    expect(pc.sent('/key')).toHaveLength(settled);
    expect(pc.sent('/key').every((body) => body['key'] === 'BACKSPACE')).toBe(true);
  });

  test('o Ctrl armado vale para a próxima tecla, com o painel aberto, e solta', async ({
    page,
  }) => {
    await openPc(page);
    await openKeys(page);
    await page.getByRole('button', { name: 'Mais teclas', exact: true }).click();
    const panel = page.getByRole('group', { name: 'Mais teclas' }).last();
    await expect(panel).toBeVisible();
    await arm(page, 'Ctrl');
    await expect(page.locator('.armed')).toContainText('Ctrl');
    await page.getByRole('button', { name: 'Tab', exact: true }).click();
    await expect(page.locator('.armed')).toHaveCount(0);
    await panel.getByRole('button', { name: 'Seta para a direita' }).click();
    await panel.getByRole('button', { name: 'Fn' }).click();
    await panel.getByRole('button', { name: 'F5', exact: true }).click();
    await expect
      .poll(() => pc.sent('/key'))
      .toEqual([{ key: 'TAB', modifiers: ['CTRL'] }, { key: 'RIGHT' }, { key: 'F5' }]);
    expect(await hiddenControls(page)).toEqual([]);
  });

  test('o painel aberto não deixa nenhum controle atrás da barra de abas', async ({ page }) => {
    await openPc(page);
    await openKeys(page);
    await page.getByRole('button', { name: 'Mais teclas', exact: true }).click();
    await page.getByRole('button', { name: 'Fn' }).click();
    await pushPageDown(page);
    expect(await hiddenControls(page)).toEqual([]);
    expect(await smallTargets(page)).toEqual([]);
  });

  test('Energia abre por cima do controle, e o endereço dela também: fechar leva ao controle', async ({
    page,
  }) => {
    const power = page.getByRole('dialog', { name: 'Energia do PC' });
    await openPc(page);
    await page.getByRole('button', { name: 'Energia do PC', exact: true }).click();
    await expect(power).toBeVisible();
    await expect(page).toHaveURL(/\/pc\/?$/);
    await page.keyboard.press('Escape');
    await expect(power).toHaveCount(0);
    await expect(page).toHaveURL(/\/pc\/?$/);

    await openPc(page, '/pc/energia');
    await expect(power).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page).toHaveURL(/\/pc\/?$/);
    await expect(power).toHaveCount(0);
    await expect(page.locator('.pad')).toBeVisible();
  });

  test('o endereço antigo de Mais opções leva ao controle, e Ajustes está no menu', async ({
    page,
  }) => {
    await page.goto('/pc/mais');
    await expect(status(page)).toHaveText('Conectado');
    await expect(page).toHaveURL(/\/pc\/?$/);
    await expect(page.locator('.pad')).toBeVisible();
    await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
    const menu = page.getByRole('dialog', { name: 'Mais opções' });
    await menu.getByRole('button', { name: 'Ajustes', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Ajustes' })).toBeVisible();
  });

  test('o endereço antigo do teclado leva à tela do mouse, com o teclado pedido', async ({
    page,
  }) => {
    await page.goto('/pc/teclado');
    await expect(status(page)).toHaveText('Conectado');
    await expect(page).toHaveURL(/\/pc\/\?teclado=1$/);
    await expect(page.locator('.pad')).toBeVisible();
  });

  test('com o PC desconectado a barra some junto com a tela e volta quando ele volta', async ({
    page,
  }) => {
    pc.status = { available: true, online: false, apps: [] };
    await page.goto('/pc');
    await expect(page.getByRole('heading', { name: 'PC Desconectado' })).toBeVisible();
    await expect(page.locator('app-pc-action-bar')).toHaveCount(0);
  });

  test('mantém a tela acesa enquanto está aberta e solta ao sair', async ({ page }) => {
    await page.addInitScript(() => {
      const log: string[] = [];
      (window as unknown as { wakeLog: string[] }).wakeLog = log;
      Object.defineProperty(navigator, 'wakeLock', {
        configurable: true,
        value: {
          request: (type: string) => {
            log.push(`request:${type}`);
            return Promise.resolve({
              release: () => {
                log.push('release');
                return Promise.resolve();
              },
              addEventListener: () => undefined,
            });
          },
        },
      });
    });
    await openPc(page);
    const log = () => page.evaluate(() => (window as unknown as { wakeLog: string[] }).wakeLog);
    await expect.poll(log).toEqual(['request:screen']);
    await openRemotes(page);
    await expect.poll(log).toEqual(['request:screen', 'release']);
  });

  test('a dica de primeiro uso some ao primeiro toque e não volta', async ({ page }) => {
    await openPc(page);
    await expect(page.locator('.hints svg')).toHaveCount(3);
    const { x, y } = await padCenter(page);
    await tap(page, x, y);
    await expect(page.locator('.hints')).toHaveCount(0);
    await page.reload();
    await expect(status(page)).toHaveText('Conectado');
    await expect(page.locator('.hints')).toHaveCount(0);
  });
});

test.describe('Gestos', () => {
  const clicks = () => pc.sent('/click');

  test('um toque clica e deixa um anel onde o dedo estava; o anel some sozinho', async ({
    page,
  }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    await tap(page, x, y);
    await expect.poll(clicks).toEqual([{ button: 'LEFT' }]);
    await expect(page.locator('.ring[data-kind="left"]')).toBeVisible();
    await expect(page.locator('.ring')).toHaveCount(0);
  });

  test('o toque de dois dedos é o clique direito, e o de três é o do meio', async ({ page }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    await fingers(page, [
      { type: 'down', id: 1, x: x - 30, y },
      { type: 'down', id: 2, x: x + 30, y },
      { type: 'up', id: 1, x: x - 30, y, wait: 40 },
      { type: 'up', id: 2, x: x + 30, y },
    ]);
    await expect.poll(clicks).toEqual([{ button: 'RIGHT' }]);
    await expect(page.locator('.ring[data-kind="right"]')).toBeVisible();

    await fingers(page, [
      { type: 'down', id: 1, x: x - 50, y },
      { type: 'down', id: 2, x, y },
      { type: 'down', id: 3, x: x + 50, y },
      { type: 'up', id: 1, x: x - 50, y, wait: 40 },
      { type: 'up', id: 2, x, y },
      { type: 'up', id: 3, x: x + 50, y },
    ]);
    await expect.poll(clicks).toEqual([{ button: 'RIGHT' }, { button: 'MIDDLE' }]);
    await expect(page.locator('.ring[data-kind="middle"]')).toBeVisible();
  });

  test('o clique do meio com três dedos se desliga nos ajustes', async ({ page }) => {
    await openPc(page);
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const sheet = page.getByRole('dialog', { name: 'Ajustes' });
    await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
    await sheet.getByRole('switch', { name: 'Clique do meio com três dedos' }).uncheck();
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
    const { x, y } = await padCenter(page);
    await fingers(page, [
      { type: 'down', id: 1, x: x - 50, y },
      { type: 'down', id: 2, x, y },
      { type: 'down', id: 3, x: x + 50, y },
      { type: 'up', id: 1, x: x - 50, y, wait: 40 },
      { type: 'up', id: 2, x, y },
      { type: 'up', id: 3, x: x + 50, y },
    ]);
    // Prova de ausência: o clique sairia no soltar do último dedo (sem timer); a janela cobre a ida até o simulador.
    await page.waitForTimeout(200);
    expect(clicks()).toEqual([]);
  });

  test('o dedo parado aperta o botão só depois de 450 ms, e antes disso nada sai', async ({
    page,
  }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    await page.mouse.move(x, y);
    await page.mouse.down();
    // O que se testa é o tempo: antes de LONG_PRESS_MS (450) nada sai. O gesto usa o `timeStamp` real dos eventos, que o
    // relógio falso do Playwright não controla, então a espera é de verdade.
    await page.waitForTimeout(300);
    expect(clicks()).toEqual([]);
    await expect(page.locator('.pad.holding')).toBeVisible();
    await expect.poll(clicks).toEqual([{ button: 'LEFT', action: 'DOWN' }]);
    await page.mouse.up();
    await expect.poll(() => clicks().map((body) => body['action'])).toEqual(['DOWN', 'UP']);
  });

  test('arrastar com toque duplo: o toque clica, o segundo toque andando aperta, e soltar solta', async ({
    page,
  }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    await fingers(page, [
      { type: 'down', id: 1, x, y },
      { type: 'up', id: 1, x, y, wait: 50 },
      { type: 'down', id: 1, x: x + 2, y, wait: 120 },
      { type: 'move', id: 1, x: x + 30, y, wait: 16 },
      { type: 'move', id: 1, x: x + 60, y: y + 10, wait: 16 },
      { type: 'move', id: 1, x: x + 90, y: y + 20, wait: 16 },
      { type: 'up', id: 1, x: x + 90, y: y + 20, wait: 16 },
    ]);
    await expect
      .poll(() => clicks())
      .toEqual([
        { button: 'LEFT' },
        { button: 'LEFT', action: 'DOWN' },
        { button: 'LEFT', action: 'UP' },
      ]);
    const moved = pc.sent('/pointer').reduce((sum, body) => sum + Number(body['dx']), 0);
    expect(moved).toBeGreaterThanOrEqual(80);
  });

  test('com a opção desligada, o segundo toque andando só move o ponteiro', async ({ page }) => {
    await openPc(page);
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const sheet = page.getByRole('dialog', { name: 'Ajustes' });
    await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
    await sheet.getByRole('switch', { name: 'Toque duplo arrasta' }).uncheck();
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(sheet).toHaveCount(0);
    const { x, y } = await padCenter(page);
    await fingers(page, [
      { type: 'down', id: 1, x, y },
      { type: 'up', id: 1, x, y, wait: 50 },
      { type: 'down', id: 1, x: x + 2, y, wait: 120 },
      { type: 'move', id: 1, x: x + 40, y, wait: 16 },
      { type: 'up', id: 1, x: x + 40, y, wait: 16 },
    ]);
    await expect.poll(() => pc.sent('/pointer').length).toBeGreaterThan(0);
    expect(clicks()).toEqual([{ button: 'LEFT' }]);
  });

  test('os ajustes novos ficam guardados neste aparelho', async ({ page }) => {
    await openPc(page);
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const sheet = page.getByRole('dialog', { name: 'Ajustes' });
    await sheet.getByRole('slider', { name: 'Rolagem' }).fill('6');
    await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
    await sheet.getByRole('switch', { name: 'Toque duplo arrasta' }).uncheck();
    await sheet.getByRole('switch', { name: 'Toque duplo é o botão direito' }).check();
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.reload();
    await expect(status(page)).toHaveText('Conectado');
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const again = page.getByRole('dialog', { name: 'Ajustes' });
    await expect(again.getByRole('slider', { name: 'Rolagem' })).toHaveValue('6');
    await again.getByRole('button', { name: 'Mais Ajustes' }).click();
    await expect(again.getByRole('switch', { name: 'Toque duplo arrasta' })).not.toBeChecked();
    await expect(
      again.getByRole('switch', { name: 'Toque duplo é o botão direito' }),
    ).toBeChecked();
    await expect(
      again.getByRole('switch', { name: 'Clique do meio com três dedos' }),
    ).toBeChecked();
  });
});

test.describe('Digitação ao vivo', () => {
  /** Abre o teclado do celular (o foco nasce no toque do botão) e devolve o campo escondido. */
  async function openKeyboard(page: Page) {
    await openKeys(page);
    const field = page.getByLabel('Digitar no PC');
    await expect(field).toBeFocused();
    return field;
  }
  const typed = () =>
    pc
      .sent('/text')
      .map((body) => String(body['text']))
      .join('');

  test('cada letra vai ao PC na hora, sem botão de enviar, e o campo não mostra nada', async ({
    page,
  }) => {
    await openPc(page);
    await openKeyboard(page);
    await expect(
      page.locator('app-pc-action-bar').getByRole('button', { name: 'Teclado', exact: true }),
    ).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.type('olá, mundo');
    await expect.poll(typed).toBe('olá, mundo');
    await expect(page.getByRole('button', { name: 'Digitar', exact: true })).toHaveCount(0);
  });

  test('o que se digita aparece numa linha acima da barra, esconde num toque e some ao fechar', async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme: 'dark' });
    await openPc(page);
    const field = await openKeyboard(page);
    await field.pressSequentially('ola mundo');
    await field.press('Backspace');
    await field.press('Enter');
    await expect.poll(() => pc.sent('/key').some((body) => body['key'] === 'ENTER')).toBe(true);
    const echo = page.locator('.echo-line');
    await expect(echo).toHaveText('ola mund⏎');
    await screenshot(page, join(SHOTS, `pc-eco-digitado-${info.project.name}.png`));
    // A linha não é região viva, e o botão de esconder é um alvo inteiro.
    await expectNoA11yViolations(page);
    expect(await smallTargets(page)).toEqual([]);
    // Esconder não fecha o teclado do celular, e o texto sai da tela.
    await page.getByRole('button', { name: 'Esconder o que digito' }).click();
    await expect(echo).toHaveCount(0);
    await expect(field).toBeFocused();
    await page.getByRole('button', { name: 'Mostrar o que digito' }).click();
    await expect(echo).toHaveText('ola mund⏎');
    // Fechar o teclado apaga o eco: abrir de novo começa vazio (só a faixa que diz onde as letras vão aparecer).
    await page
      .locator('app-pc-action-bar')
      .getByRole('button', { name: 'Teclado', exact: true })
      .click();
    await expect(page.locator('.echo')).toHaveCount(0);
    await openKeyboard(page);
    await expect(echo).toHaveCount(0);
    await expect(page.locator('.echo')).toHaveText('O que você digitar aparece aqui');
    await expectNoA11yViolations(page);
    // Nada do texto foi guardado no aparelho.
    const stored = await page.evaluate(() =>
      JSON.stringify({ ...localStorage, ...sessionStorage }),
    );
    expect(stored).not.toContain('mund');
  });

  test('com a rede lenta o que se digita se junta: poucos pedidos, o texto inteiro e na ordem', async ({
    page,
  }) => {
    pc.commandDelayMs = 300;
    await openPc(page);
    await openKeyboard(page);
    await page.keyboard.type('abcdefghij', { delay: 20 });
    await expect.poll(typed).toBe('abcdefghij');
    // Uma letra por pedido seriam dez; o que chegou enquanto um voava saiu junto.
    expect(pc.sent('/text').length).toBeLessThanOrEqual(4);
    expect(pc.sent('/key')).toEqual([]);
  });

  test('apagar manda Backspace, mesmo com o campo vazio', async ({ page }) => {
    await openPc(page);
    const field = await openKeyboard(page);
    await field.press('Backspace');
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'BACKSPACE' }]);
    await field.pressSequentially('ab');
    await expect.poll(typed).toBe('ab');
    await field.press('Backspace');
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'BACKSPACE' }, { key: 'BACKSPACE' }]);
  });

  test('Enter e Tab saem como tecla, nunca como texto, e o foco fica no campo', async ({
    page,
  }) => {
    await openPc(page);
    const field = await openKeyboard(page);
    await field.pressSequentially('oi');
    await field.press('Enter');
    await field.press('Tab');
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'ENTER' }, { key: 'TAB' }]);
    expect(typed()).toBe('oi');
    await expect(field).toBeFocused();
  });

  test('o Enter da barra de ações nunca passa na frente do texto digitado antes dele', async ({
    page,
  }) => {
    pc.commandDelayMs = 250;
    await openPc(page);
    const field = await openKeyboard(page);
    await field.pressSequentially('oi');
    await page.getByRole('button', { name: 'Enter', exact: true }).click();
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'ENTER' }]);
    expect(typed()).toBe('oi');
  });

  test('apagar na barra tira também a letra do campo, e o texto seguinte sai certo', async ({
    page,
  }) => {
    await openPc(page);
    const field = await openKeyboard(page);
    await field.pressSequentially('ab');
    await expect.poll(typed).toBe('ab');
    await page.getByRole('button', { name: 'Apagar', exact: true }).click();
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'BACKSPACE' }]);
    await field.pressSequentially('c');
    await expect.poll(typed).toBe('abc');
  });

  test('o preenchimento invisível do campo nunca vai ao PC, nem se o campo perder e ganhar o foco', async ({
    page,
  }) => {
    await openPc(page);
    const field = await openKeyboard(page);
    await field.pressSequentially('ab');
    await expect.poll(typed).toBe('ab');
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    // O foco volta com o texto do campo todo selecionado (como no Tab): digitar por cima não apaga nada do PC.
    await field.pressSequentially('c');
    await expect.poll(typed).toBe('abc');
    expect(typed()).not.toContain('​');
    expect(pc.sent('/key')).toEqual([]);
  });

  test('uma tecla armada com uma letra digitada vira o atalho, e a letra não vira texto', async ({
    page,
  }) => {
    await openPc(page);
    await openKeyboard(page);
    await page
      .getByRole('group', { name: 'Teclas armadas' })
      .getByRole('button', { name: 'Win' })
      .click();
    await page.keyboard.type('d');
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'D', modifiers: ['WIN'] }]);
    expect(pc.sent('/text')).toEqual([]);
    await expect(page.locator('.armed')).toHaveCount(0);
  });

  test('um texto colado com várias linhas sai linha a linha, com Enter entre elas', async ({
    page,
  }) => {
    await openPc(page);
    const field = await openKeyboard(page);
    await page.keyboard.insertText('um\ndois\ntrês');
    await expect.poll(typed).toBe('umdoistrês');
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'ENTER' }, { key: 'ENTER' }]);
    await expect(field).toBeFocused();
  });

  test('tocar uma tecla da barra com o teclado aberto o mantém aberto, e o botão do teclado o fecha', async ({
    page,
  }) => {
    await openPc(page);
    const field = await openKeyboard(page);
    await page.getByRole('button', { name: 'Tab', exact: true }).click();
    await expect(field).toBeFocused();
    const toggle = page
      .locator('app-pc-action-bar')
      .getByRole('button', { name: 'Teclado', exact: true });
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await toggle.click();
    // Fechado de propósito: a barra sai junto e nada o reabre.
    await expect(toggle).toHaveCount(0);
    await expect(field).not.toBeFocused();
  });

  test('o sistema fechar o teclado (o foco sai do campo sem toque na tela) desliga o botão', async ({
    page,
  }) => {
    await openPc(page);
    const field = await openKeyboard(page);
    // Acabado o toque no botão do teclado, perder o foco é o sistema.
    await field.evaluate((element) => (element as HTMLElement).blur());
    await expect(page.locator('app-pc-action-bar')).toHaveCount(0);
  });

  test('uma tecla que falha com texto esperando atrás avisa que o texto não foi enviado e recomeça o campo', async ({
    page,
  }) => {
    pc.commandDelayMs = 150;
    await openPc(page);
    const field = await openKeyboard(page);
    pc.commandFailure = { status: 504, kind: 'timeout' };
    pc.failOnly = (request) => request.path === '/key';
    await page.getByRole('button', { name: 'Enter', exact: true }).click();
    await field.pressSequentially('oi');
    await expect(page.locator('.toast')).toContainText('O texto não foi enviado.');
    await expect(page.locator('.notice')).toHaveCount(0); // um aviso por vez
    expect(typed()).toBe('');
    pc.commandFailure = null;
    await field.pressSequentially('z');
    await expect.poll(typed).toBe('z');
  });

  test('o emoji vai inteiro', async ({ page }) => {
    await openPc(page);
    const field = await openKeyboard(page);
    await field.pressSequentially('oi ');
    await page.keyboard.insertText('😀');
    await expect.poll(typed).toBe('oi 😀');
  });

  test('uma falha incerta avisa que parte do texto pode não ter chegado e recomeça o campo', async ({
    page,
  }) => {
    await openPc(page);
    const field = await openKeyboard(page);
    pc.commandFailure = { status: 504, kind: 'timeout' };
    await field.pressSequentially('a');
    await expect(page.locator('.toast')).toContainText('Parte do texto pode não ter chegado.');
    // Um aviso por vez: o motivo (o aviso de falha da tela) espera o desta conta sair, sem os dois empilhados.
    await expect(page.locator('.notice')).toHaveCount(0);
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 8_000 });
    await expect(page.locator('.notice')).toContainText('O PC não respondeu a tempo.');
    pc.commandFailure = null;
    await field.pressSequentially('z');
    await expect.poll(typed).toBe('az');
  });

  test('o painel de teclas continua à mão com o teclado aberto, e nada fica atrás da barra de abas', async ({
    page,
  }) => {
    await openPc(page);
    await openKeyboard(page);
    await page.getByRole('button', { name: 'Mais teclas', exact: true }).click();
    expect(await hiddenControls(page)).toEqual([]);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
  });
});

test.describe('Atalhos', () => {
  const keyRequests = () => pc.sent('/key');
  const openSheet = async (page: Page) => {
    await page.getByRole('button', { name: 'Atalhos', exact: true }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Atalhos' });
    await expect(sheet).toBeVisible();
    return sheet;
  };

  test('a aba mostra o catálogo agrupado, e tocar envia o atalho como tecla e modificadores', async ({
    page,
  }) => {
    await openPc(page, '/pc/atalhos');
    for (const title of ['Fixados', 'Edição', 'Janela', 'Sistema', 'Navegador']) {
      await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible();
    }
    await expect(page.locator('app-pc-fold')).toHaveCount(4);
    await page.locator('[data-shortcut="copy"]').first().click();
    await openGroup(page, 'Janela');
    await page.locator('[data-shortcut="switch-window"]').click();
    await openGroup(page, 'Sistema');
    await expect(page.locator('[data-shortcut="switch-window"]')).toHaveCount(0);
    await page.locator('[data-shortcut="task-manager"]').click();
    await openGroup(page, 'Navegador');
    await page.locator('[data-shortcut="reopen-tab"]').click();
    await expect.poll(keyRequests).toEqual([
      { key: 'C', modifiers: ['CTRL'] },
      { key: 'TAB', modifiers: ['ALT'] },
      { key: 'ESCAPE', modifiers: ['CTRL', 'SHIFT'] },
      { key: 'T', modifiers: ['CTRL', 'SHIFT'] },
    ]);
  });

  test('vídeo e slides ficam em Mídia: a linha da aba leva à página, e a da folha abre a Mídia no lugar dela', async ({
    page,
  }) => {
    const row = (scope: Page | Locator) =>
      scope.getByRole('button', { name: 'Vídeo e slides ficam em Mídia' });
    await openPc(page, '/pc/atalhos');
    await row(page).click();
    await expect(page).toHaveURL(/\/pc\/midia$/);

    await openPc(page);
    const sheet = await openSheet(page);
    await row(sheet).click();
    await expect(sheet).toHaveCount(0);
    const media = page.getByRole('dialog', { name: 'Mídia' });
    await media.getByRole('tab', { name: 'Slides' }).click();
    await media.locator('[data-shortcut="slides-end"]').click();
    await expect.poll(keyRequests).toEqual([{ key: 'ESCAPE' }]);
    await expect(page).toHaveURL(/\/pc\/?$/);
  });

  test('um atalho de vídeo ou de slides já fixado segue fixado e manda a tecla', async ({
    page,
  }) => {
    await pinOnly(page, ['video-back-10', 'slides-next']);
    await expect(page.locator('.cells.pinned .name')).toHaveText(['Voltar 10 s', 'Próximo Slide']);
    await page.locator('[data-shortcut="video-back-10"]').click();
    await page.locator('[data-shortcut="slides-next"]').click();
    await expect.poll(keyRequests).toEqual([{ key: 'J' }, { key: 'RIGHT' }]);
  });

  test('bloquear é a ação de energia do PC, na hora, sem Win+L', async ({ page }) => {
    await openPc(page, '/pc/atalhos');
    await page.locator('[data-shortcut="lock"]').click();
    await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'LOCK' }]);
    expect(keyRequests()).toEqual([]);
  });

  test('o texto de cada atalho diz o que faz, e a tecla só aparece na edição', async ({ page }) => {
    await openPc(page, '/pc/atalhos');
    const copy = page.locator('[data-shortcut="copy"]').first();
    await expect(copy.locator('.name')).toHaveText('Copiar');
    await expect(copy.locator('.keys')).toHaveCount(0);
    await page.getByRole('button', { name: 'Editar fixados' }).click();
    await expect(copy.locator('.keys')).toHaveText('Ctrl+C');
  });

  test('as teclas armadas valem para uma tecla do painel e se soltam', async ({ page }) => {
    await openPc(page);
    await openKeys(page);
    await page.getByRole('button', { name: 'Mais teclas', exact: true }).click();
    const panel = page.getByRole('group', { name: 'Mais teclas' }).last();
    await arm(page, 'Ctrl');
    await arm(page, 'Alt');
    await panel.getByRole('button', { name: 'Del (Delete)' }).click();
    await expect.poll(keyRequests).toEqual([{ key: 'DELETE', modifiers: ['CTRL', 'ALT'] }]);
    await expect(page.locator('.armed')).toHaveCount(0);
  });

  test('as teclas armadas aparecem na aba Atalhos e na folha, e sair do módulo as solta', async ({
    page,
  }) => {
    await openPc(page);
    await openKeys(page);
    await arm(page, 'Win');
    // Na folha do raio.
    await closeKeys(page);
    const sheet = await openSheet(page);
    await expect(sheet.getByRole('button', { name: 'Soltar Win' })).toBeVisible();
    await openGroup(sheet, 'Edição');
    await sheet.locator('[data-shortcut="find"]').first().click();
    await expect.poll(keyRequests).toEqual([{ key: 'F', modifiers: ['CTRL', 'WIN'] }]);
    await expect(sheet.locator('app-pc-armed-pills .pill')).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();

    // Na folha dos Atalhos, e a pílula solta a tecla.
    await openKeys(page);
    await arm(page, 'Win');
    await closeKeys(page);
    await bottomKey(page, 'shortcuts').click();
    const shortcuts = page.getByRole('dialog', { name: 'Atalhos' });
    const pill = shortcuts.locator('app-pc-armed-pills .pill');
    await expect(pill).toHaveText('Win');
    await pill.click();
    await expect(pill).toHaveCount(0);
    await shortcuts.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(shortcuts).toHaveCount(0);

    // Sair do módulo solta o que ficou armado.
    await openKeys(page);
    await arm(page, 'Alt');
    await expect(page.locator('.armed')).toContainText('Alt');
    await page.getByRole('link', { name: 'Voltar ao Início' }).click();
    await page
      .locator('article[data-module="pc"]')
      .getByRole('link', { name: 'PC: Abrir controle' })
      .click();
    await expect(status(page)).toHaveText('Conectado');
    await expect(page.locator('.armed')).toHaveCount(0);
  });

  test('a folha do raio abre sobre o mouse, fica aberta depois de cada toque e fecha pelo X', async ({
    page,
  }) => {
    await openPc(page);
    const sheet = await openSheet(page);
    await openGroup(sheet, 'Janela');
    await sheet.locator('[data-shortcut="switch-window"]').first().click();
    await sheet.locator('[data-shortcut="switch-window"]').first().click();
    await sheet.locator('[data-shortcut="show-desktop"]').first().click();
    await expect.poll(keyRequests).toEqual([
      { key: 'TAB', modifiers: ['ALT'] },
      { key: 'TAB', modifiers: ['ALT'] },
      { key: 'D', modifiers: ['WIN'] },
    ]);
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(sheet).toHaveCount(0);
  });

  test('a folha fecha pelo Esc e as teclas de baixo seguem à mão', async ({ page }) => {
    await openPc(page);
    const sheet = await openSheet(page);
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
    await expect(bottomKey(page, 'shortcuts')).toBeEnabled();
  });

  test('Arrastar vive na folha: trava o botão esquerdo até soltar, e fechar a folha não o solta', async ({
    page,
  }) => {
    await openPc(page);
    const sheet = await openSheet(page);
    await openGroup(sheet, 'Janela');
    const drag = sheet.getByRole('button', { name: 'Arrastar' });
    await drag.click();
    await expect(drag).toHaveAttribute('aria-pressed', 'true');
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(page.locator('.pad.holding')).toBeVisible();
    // Com o botão preso, a folha já abre em Janela.
    const again = await openSheet(page);
    await again.getByRole('button', { name: 'Arrastar' }).click();
    await expect
      .poll(() => pc.sent('/click').map((body) => body['action']))
      .toEqual(['DOWN', 'UP']);
  });

  test('esconder a página com o botão travado pela folha solta o botão', async ({ page }) => {
    await openPc(page);
    const sheet = await openSheet(page);
    await openGroup(sheet, 'Janela');
    await sheet.getByRole('button', { name: 'Arrastar' }).click();
    await expect(sheet.getByRole('button', { name: 'Arrastar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await expect
      .poll(() => pc.sent('/click').map((body) => body['action']))
      .toEqual(['DOWN', 'UP']);
  });

  test('os fixados se editam com o lápis e voltam depois de recarregar', async ({ page }) => {
    await openPc(page, '/pc/atalhos');
    const pinnedGroup = () => page.locator('section.group').first();
    await expect(pinnedGroup().locator('[data-shortcut="save"]')).toHaveCount(0);
    await page.getByRole('button', { name: 'Editar fixados' }).click();
    await openGroup(page, 'Edição');
    // Editando, tocar fixa e nada é enviado.
    await page.locator('[data-shortcut="save"]').last().click();
    await expect(pinnedGroup().locator('[data-shortcut="save"]')).toHaveCount(1);
    await pinnedGroup().locator('[data-shortcut="copy"]').click();
    await expect(pinnedGroup().locator('[data-shortcut="copy"]')).toHaveCount(0);
    expect(keyRequests()).toEqual([]);

    await page.reload();
    await expect(status(page)).toHaveText('Conectado');
    await expect(pinnedGroup().locator('[data-shortcut="save"]')).toHaveCount(1);
    await expect(pinnedGroup().locator('[data-shortcut="copy"]')).toHaveCount(0);
    // Fora da edição, o fixado envia.
    await pinnedGroup().locator('[data-shortcut="save"]').click();
    await expect.poll(keyRequests).toEqual([{ key: 'S', modifiers: ['CTRL'] }]);
  });

  test('os fixados ficam guardados por conta neste aparelho', async ({ page }) => {
    await openPc(page, '/pc/atalhos');
    await page.getByRole('button', { name: 'Editar fixados' }).click();
    await openGroup(page, 'Edição');
    await page.locator('[data-shortcut="save"]').last().click();
    const names = await page.evaluate(() =>
      Object.keys(localStorage).filter((name) => name.startsWith('uniover.pc.pinned.v1.')),
    );
    expect(names).toHaveLength(1);
    expect(names[0]).not.toBe('uniover.pc.pinned.v1');
  });

  test('sem PC a aba não mostra atalhos mortos', async ({ page }) => {
    pc.status = { available: true, online: false, apps: [] };
    await page.goto('/pc/atalhos');
    await expect(page.getByRole('heading', { name: 'PC Desconectado' })).toBeVisible();
    await expect(page.locator('[data-shortcut]')).toHaveCount(0);
  });

  test('a aba cabe na tela, tem alvos de 44 px e nenhuma falha de acessibilidade', async ({
    page,
  }) => {
    await openPc(page, '/pc/atalhos');
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    // Com um grupo aberto, e na edição (com a tecla embaixo do nome).
    await openGroup(page, 'Sistema');
    await settle(page);
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await page.getByRole('button', { name: 'Editar fixados' }).click();
    await settle(page);
    await expectNoA11yViolations(page);
  });

  test('a espera pela tela parada inclui o grupo que abre quando outra animação termina', async ({
    page,
  }) => {
    await openPc(page, '/pc/atalhos');
    const group = page.locator('app-pc-fold').getByRole('button', { name: 'Sistema', exact: true });
    await group.evaluate((button: HTMLElement) => {
      void button.animate(null, 100).finished.then(() => button.click());
    });
    await settle(page);
    const opening = await page.evaluate(() =>
      Array.from(document.querySelectorAll('.ui-collapse'), (body) => body.getAnimations().length),
    );
    expect(opening).toEqual([0]);
  });

  test('a folha aberta tem alvos de 44 px, cabe na janela e não tem falha de acessibilidade', async ({
    page,
  }) => {
    await openPc(page);
    const sheet = await openSheet(page);
    await openGroup(sheet, 'Sistema');
    await settle(page);
    const box = (await sheet.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 0.5);
    expect(box.width).toBeLessThanOrEqual(viewport.width + 0.5);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
  });
});

test('a physical keyboard alone reaches every key of the row and closes it', async ({ page }) => {
  await openPc(page);
  const row = page.locator('app-pc-action-bar');
  const key = (name: string) => row.getByRole('button', { name, exact: true });
  const field = page.getByLabel('Digitar no PC');
  /** Tab moves between the keys in order, so the steps between two of them are fixed. */
  const tabTo = async (name: string, step: 'Tab' | 'Shift+Tab' = 'Tab') => {
    for (let i = 0; i < 12; i++) {
      if (await key(name).evaluate((el) => el === document.activeElement)) return;
      await page.keyboard.press(step);
    }
    await expect(key(name)).toBeFocused();
  };

  await bottomKey(page, 'keyboard').focus();
  await page.keyboard.press('Enter');
  await expect(field).toBeFocused();
  await expect(row).toBeVisible();

  // Esc leaves the field for the first key and does not go to the PC.
  await page.keyboard.press('Escape');
  await expect(key('Ctrl')).toBeFocused();
  expect(pc.sent('/key')).toEqual([]);

  // Using a key keeps the focus on it.
  await tabTo('Esc (Escape)');
  await page.keyboard.press('Enter');
  await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'ESCAPE' }]);
  await expect(key('Esc (Escape)')).toBeFocused();

  // The panel opens with the focus inside it, and Esc goes back to its key.
  await tabTo('Mais teclas');
  await page.keyboard.press('Enter');
  const panel = page.locator('app-pc-key-panel');
  await expect(panel.locator('button:focus')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(key('Mais teclas')).toBeFocused();

  // Back to the field, where Tab still goes to the PC, and out again.
  await tabTo('Ctrl', 'Shift+Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(field).toBeFocused();
  await page.keyboard.press('Tab');
  await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'ESCAPE' }, { key: 'TAB' }]);
  await expect(field).toBeFocused();

  await page.keyboard.press('Escape');
  await tabTo('Teclado');
  await page.keyboard.press('Enter');
  await expect(row).toHaveCount(0);
  await expect(bottomKey(page, 'keyboard')).toBeVisible();
});

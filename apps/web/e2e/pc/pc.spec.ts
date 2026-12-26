import { join } from 'node:path';
import { type Locator, Page } from '@playwright/test';
import { GUEST, IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, screenshot, test } from '../fixtures';
import {
  afterFrames,
  expectNoA11yViolations,
  settle,
  smallTargets,
} from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { trackPosts } from './in-flight';
import { PcMock, READY, mockPcApi } from './pc-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

/** Onde vão os prints (quem roda o teste aponta uma pasta); sem a variável, ficam em `test-results`. */
const SHOTS = process.env['PC_SHOTS'] ?? 'test-results';

let identity: IdentityMock;
let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  // A Início consulta o estado da casa e abre o fluxo de eventos da TV: sem ela as telas dependeriam da API real.
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
});

/** The round keys at the bottom of the remote (left to right: Teclado, Atalhos, Mídia, Transferência). */
const bottomKey = (page: Page, key: 'keyboard' | 'shortcuts' | 'media' | 'clipboard') =>
  page.locator(`app-pc-bottom-keys [data-key="${key}"]`);
/** The row of keys (Enter, Apagar, Esc, Tab, Mais teclas) only exists with the phone keyboard open. */
async function openKeys(page: Page) {
  if ((await page.locator('app-pc-action-bar').count()) > 0) return;
  await bottomKey(page, 'keyboard').click();
  await expect(page.locator('app-pc-action-bar')).toBeVisible();
}

/** Arms a key for the next one, in the row over the phone keyboard. */
async function arm(page: Page, name: 'Ctrl' | 'Alt' | 'Win') {
  await page
    .locator('app-pc-action-bar')
    .getByRole('group', { name: 'Teclas armadas' })
    .getByRole('button', { name, exact: true })
    .click();
}

/** Leaves the mouse for the page of the remotes, by the menu of the header. */
async function openRemotes(page: Page) {
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Mais opções' })
    .getByRole('button', { name: 'Controles de Apps', exact: true })
    .click();
  await expect(page).toHaveURL(/\/pc\/controles$/);
}

/** Closes the phone keyboard: the row goes away and the bottom keys come back. */
async function closeKeys(page: Page) {
  await page
    .locator('app-pc-action-bar')
    .getByRole('button', { name: 'Teclado', exact: true })
    .click();
  await expect(page.locator('app-pc-action-bar')).toHaveCount(0);
}

const status = (page: Page) => page.getByRole('status').filter({ hasText: /Conectado|Sem/ });

/** The remote draws its own header; each sub-page has the app header with its own title. */
const PAGE_TITLES: Readonly<Record<string, string>> = {
  '/pc/atalhos': 'Atalhos',
  '/pc/midia': 'Mídia',
  '/pc/energia': 'Energia do PC',
  '/pc/area-de-transferencia': 'Área de Transferência',
  '/pc/controles': 'Controles de Apps',
};

async function openPc(page: Page, path = '/pc') {
  await page.goto(path);
  const title = PAGE_TITLES[path.split('?')[0]] ?? 'PC';
  await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
  await expect(status(page)).toHaveText('Conectado');
  await settle(page);
}

/** Abre um grupo de atalhos (um por vez: o que estava aberto fecha). */
const openGroup = (scope: Page | Locator, name: string) =>
  scope.locator('app-pc-fold').getByRole('button', { name, exact: true }).click();

/** Os fixados de quem escolheu antes estes atalhos, mesmo os que a folha não lista mais. Deixa a aba Atalhos aberta. */
async function pinOnly(page: Page, ids: readonly string[]) {
  await openPc(page, '/pc/atalhos');
  await page.getByRole('button', { name: 'Editar fixados' }).click();
  await page.locator('.cells.pinned [data-shortcut="copy"]').click();
  await page.evaluate((list) => {
    const name = Object.keys(localStorage).find((key) => key.startsWith('uniover.pc.pinned.v1.'))!;
    localStorage.setItem(name, JSON.stringify(list));
  }, ids);
  await openPc(page, '/pc/atalhos');
}

/** Um toque curto e parado do mouse (os eventos de ponteiro são os mesmos do dedo). */
async function tap(page: Page, x: number, y: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.up();
}

/** O botão esquerdo apertado pelo dedo parado: a superfície avisa na hora (sem esperar a resposta do PC). */
async function longPress(page: Page, x: number, y: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await expect(page.locator('.pad.holding')).toBeVisible();
}

/** Liga os botões Esquerdo, Arrastar e Direito pelos ajustes (vêm desligados). */
async function turnOnClickButtons(page: Page) {
  await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
  const sheet = page.getByRole('dialog', { name: 'Ajustes' });
  await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
  await sheet.getByRole('switch', { name: 'Botões de clique' }).check();
  await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(sheet).toHaveCount(0);
}

async function padCenter(page: Page) {
  const box = (await page.locator('.pad').boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

test.describe('Início', () => {
  test('o cartão do PC segue "Em Breve" sem PC ligado e abre o módulo quando há um', async ({
    page,
  }) => {
    pc.status = { available: false, online: false, apps: [] };
    await page.goto('/');
    const card = page.locator('article[data-module="pc"]');
    await expect(card).toContainText('Em Breve');
    await expect(card.locator('a')).toHaveCount(0);

    pc.status = { available: true, online: true, apps: [] };
    await page.goto('/');
    await expect(card).not.toContainText('Em Breve');
    await card.getByRole('link', { name: 'PC: Abrir controle' }).click();
    await expect(page).toHaveURL(/\/pc\/$/);
    await expect(status(page)).toHaveText('Conectado');
  });

  test('quem não tem a permissão não consulta o estado do PC e fica com o cartão planejado', async ({
    page,
  }) => {
    identity.role = 'guest';
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000051',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:training'],
    });
    await page.goto('/');
    await expect(page.locator('article[data-module="pc"]')).toContainText('Em Breve');
    expect(pc.requests.filter((r) => r.path === '/status')).toHaveLength(0);
  });
});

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

/** Os controles da tela que ficam atrás da barra de abas do app ou fora da janela (não deve haver nenhum). */
async function hiddenControls(page: Page, skip = ''): Promise<string[]> {
  return page.evaluate((skipSelector) => {
    // The remote has no app tab bar (its own bottom keys are checked like any control): the limit is the window end.
    const bar = document.querySelector('app-tab-bar')?.getBoundingClientRect();
    const tabs = bar && bar.height > 0 ? bar : { top: window.innerHeight };
    const found: string[] = [];
    for (const element of document.querySelectorAll<HTMLElement>(
      'app-pc-page button, app-pc-page a',
    )) {
      if (skipSelector && element.closest(skipSelector)) continue;
      const box = element.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (box.bottom > tabs.top + 0.5 || box.top < 0 || box.right > window.innerWidth + 0.5) {
        const label = element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '';
        found.push(`${label} bottom=${Math.round(box.bottom)} tabs=${Math.round(tabs.top)}`);
      }
    }
    return found;
  }, skip);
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

/** Um passo de dedo sintético: `down`, `move` ou `up` do dedo `id`, na posição dada, depois de `wait` ms. */
interface FingerStep {
  readonly type: 'down' | 'move' | 'up';
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly wait?: number;
}

/**
 * Dedos de verdade são eventos de ponteiro com números diferentes; o Playwright só tem um mouse. Isto manda os mesmos
 * eventos que o navegador mandaria para dois ou três dedos no touchpad.
 */
async function fingers(page: Page, steps: readonly FingerStep[]) {
  await page.evaluate(async (list) => {
    const pad = document.querySelector('.pad')!;
    for (const step of list) {
      if (step.wait) await new Promise((resolve) => setTimeout(resolve, step.wait));
      pad.dispatchEvent(
        new PointerEvent(`pointer${step.type}`, {
          pointerId: step.id,
          pointerType: 'touch',
          isPrimary: step.id === 1,
          clientX: step.x,
          clientY: step.y,
          bubbles: true,
          cancelable: true,
        }),
      );
    }
  }, steps);
}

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

  test('a rolagem de dois dedos trava no eixo: só sobe e desce, mesmo com o dedo torto', async ({
    page,
  }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    const steps: FingerStep[] = [
      { type: 'down', id: 1, x: x - 30, y },
      { type: 'down', id: 2, x: x + 30, y },
    ];
    for (let step = 1; step <= 8; step++) {
      // Principalmente vertical, com uma deriva para o lado.
      const dx = step * 3;
      const dy = step * 14;
      steps.push({ type: 'move', id: 1, x: x - 30 + dx, y: y + dy, wait: 16 });
      steps.push({ type: 'move', id: 2, x: x + 30 + dx, y: y + dy });
    }
    steps.push({ type: 'up', id: 1, x: x - 30, y: y + 112, wait: 200 });
    steps.push({ type: 'up', id: 2, x: x + 30, y: y + 112 });
    await fingers(page, steps);
    await expect.poll(() => pc.sent('/pointer').length).toBeGreaterThan(0);
    const bodies = pc.sent('/pointer');
    expect(bodies.some((body) => Number(body['scrollY']) !== 0)).toBe(true);
    expect(bodies.every((body) => body['scrollX'] === undefined)).toBe(true);
    // Rolagem não move o ponteiro.
    expect(bodies.every((body) => Number(body['dx']) === 0 && Number(body['dy']) === 0)).toBe(true);
  });

  test('um gesto rápido segue rolando depois dos dedos saírem, e um toque novo para', async ({
    page,
  }) => {
    const posts = trackPosts(page, pc);
    await openPc(page);
    const { x, y } = await padCenter(page);
    const steps: FingerStep[] = [
      { type: 'down', id: 1, x: x - 30, y: y - 150 },
      { type: 'down', id: 2, x: x + 30, y: y - 150 },
    ];
    for (let step = 1; step <= 8; step++) {
      steps.push({ type: 'move', id: 1, x: x - 30, y: y - 150 + step * 32, wait: 16 });
      steps.push({ type: 'move', id: 2, x: x + 30, y: y - 150 + step * 32 });
    }
    steps.push({ type: 'up', id: 1, x: x - 30, y: y + 106, wait: 4 });
    steps.push({ type: 'up', id: 2, x: x + 30, y: y + 106 });
    await fingers(page, steps);
    const scrolled = () =>
      pc.sent('/pointer').reduce((sum, body) => sum + Math.abs(Number(body['scrollY'] ?? 0)), 0);
    await posts.landed('/pointer');
    const atRelease = scrolled();
    // Os dedos já saíram, e a rolagem continua.
    await expect.poll(scrolled).toBeGreaterThan(atRelease);
    // Um toque novo para na hora: depois dele nada mais rola.
    await fingers(page, [{ type: 'down', id: 1, x, y }]);
    await posts.drained('/pointer');
    const afterTouch = scrolled();
    // Prova de ausência: a rolagem sozinha manda a cada quadro (lote de 32 ms); seis lotes sem pedido novo bastam.
    await page.waitForTimeout(200);
    expect(scrolled()).toBe(afterTouch);
    // O dedo que só parou a rolagem não começa uma pressão longa nem clica quando sai. Prova de ausência medida pelo
    // `timeStamp` real dos eventos (o relógio falso não o controla): passa de LONG_PRESS_MS (450) com folga.
    await page.waitForTimeout(500);
    expect(clicks()).toEqual([]);
    await fingers(page, [{ type: 'up', id: 1, x, y }]);
    // Prova de ausência: o clique sairia no soltar (sem timer); a janela cobre a ida até o simulador.
    await page.waitForTimeout(150);
    expect(clicks()).toEqual([]);
    await expect(page.locator('.pad.holding')).toHaveCount(0);
  });

  test('um toque rápido que só para a rolagem não clica, e o toque seguinte clica normalmente', async ({
    page,
  }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    const steps: FingerStep[] = [
      { type: 'down', id: 1, x: x - 30, y: y - 150 },
      { type: 'down', id: 2, x: x + 30, y: y - 150 },
    ];
    for (let step = 1; step <= 8; step++) {
      steps.push({ type: 'move', id: 1, x: x - 30, y: y - 150 + step * 32, wait: 16 });
      steps.push({ type: 'move', id: 2, x: x + 30, y: y - 150 + step * 32 });
    }
    steps.push({ type: 'up', id: 1, x: x - 30, y: y + 106, wait: 4 });
    steps.push({ type: 'up', id: 2, x: x + 30, y: y + 106 });
    await fingers(page, steps);
    // O toque rápido cai com a rolagem já seguindo sozinha: ela anda a cada quadro, e dois quadros a põem em marcha.
    await afterFrames(page);
    await fingers(page, [
      { type: 'down', id: 1, x, y },
      { type: 'up', id: 1, x, y, wait: 50 },
    ]);
    // Prova de ausência: o clique sairia no soltar (sem timer); a janela cobre a ida até o simulador.
    await page.waitForTimeout(200);
    expect(clicks()).toEqual([]);
    await tap(page, x, y);
    await expect.poll(clicks).toEqual([{ button: 'LEFT' }]);
  });

  test('a rolagem que segue sozinha para quando a página vai para o segundo plano', async ({
    page,
  }) => {
    const posts = trackPosts(page, pc);
    await openPc(page);
    const { x, y } = await padCenter(page);
    const steps: FingerStep[] = [
      { type: 'down', id: 1, x: x - 30, y: y - 150 },
      { type: 'down', id: 2, x: x + 30, y: y - 150 },
    ];
    for (let step = 1; step <= 8; step++) {
      steps.push({ type: 'move', id: 1, x: x - 30, y: y - 150 + step * 32, wait: 16 });
      steps.push({ type: 'move', id: 2, x: x + 30, y: y - 150 + step * 32 });
    }
    steps.push({ type: 'up', id: 1, x: x - 30, y: y + 106, wait: 4 });
    steps.push({ type: 'up', id: 2, x: x + 30, y: y + 106 });
    await fingers(page, steps);
    await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
    await posts.drained('/pointer');
    const scrolled = () => pc.sent('/pointer').length;
    const after = scrolled();
    // Prova de ausência: a rolagem sozinha manda a cada quadro (lote de 32 ms); seis lotes sem pedido novo bastam.
    await page.waitForTimeout(200);
    expect(scrolled()).toBe(after);
  });

  test('com "reduzir movimento" a rolagem não segue sozinha', async ({ page }) => {
    const posts = trackPosts(page, pc);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openPc(page);
    const { x, y } = await padCenter(page);
    const steps: FingerStep[] = [
      { type: 'down', id: 1, x: x - 30, y: y - 150 },
      { type: 'down', id: 2, x: x + 30, y: y - 150 },
    ];
    for (let step = 1; step <= 8; step++) {
      steps.push({ type: 'move', id: 1, x: x - 30, y: y - 150 + step * 32, wait: 16 });
      steps.push({ type: 'move', id: 2, x: x + 30, y: y - 150 + step * 32 });
    }
    steps.push({ type: 'up', id: 1, x: x - 30, y: y + 106, wait: 4 });
    steps.push({ type: 'up', id: 2, x: x + 30, y: y + 106 });
    await fingers(page, steps);
    await posts.drained('/pointer');
    const settled = pc.sent('/pointer').length;
    // Prova de ausência: a rolagem sozinha mandaria a cada quadro (lote de 32 ms); seis lotes sem pedido novo bastam.
    await page.waitForTimeout(200);
    expect(pc.sent('/pointer').length).toBe(settled);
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

test.describe('Energia', () => {
  const power = (page: Page) => page.getByRole('dialog', { name: 'Energia do PC' });
  const openMore = async (page: Page) => {
    await power(page).getByRole('button', { name: 'Mais opções' }).click();
    await settle(page);
  };

  test('bloquear vale na hora, sem pergunta', async ({ page }) => {
    await openPc(page, '/pc/energia');
    await openMore(page);
    await page.getByRole('button', { name: 'Bloquear' }).click();
    await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'LOCK' }]);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('com um PC que cancela a contagem, desligar vale no primeiro toque e a mesma linha o cancela', async ({
    page,
  }) => {
    pc.status = { ...READY, capabilities: ['pc.power.v2', 'pc.power.cancel.v1'] };
    await openPc(page, '/pc/energia');
    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    const cancel = power(page).getByRole('button', { name: /^Cancelar desligamento/ });
    await expect(cancel).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    expect(pc.sent('/power')).toMatchObject([{ action: 'SHUTDOWN', confirm: true }]);
    await cancel.click();
    await expect(page.getByRole('button', { name: 'Desligar', exact: true })).toBeVisible();
    expect(pc.sent('/power').map((body) => body['action'])).toEqual([
      'SHUTDOWN',
      'CANCEL_SHUTDOWN',
    ]);
  });

  test('num agente antigo, desligar pede confirmação, só envia depois dela e oferece cancelar a contagem', async ({
    page,
  }) => {
    await openPc(page, '/pc/energia');
    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Desligar o PC?' });
    await expect(sheet).toBeVisible();
    expect(pc.sent('/power')).toEqual([]);

    await sheet.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(sheet).toHaveCount(0);
    expect(pc.sent('/power')).toEqual([]);

    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Desligar o PC?' })
      .getByRole('button', { name: 'Desligar', exact: true })
      .click();
    await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'SHUTDOWN', confirm: true }]);
    await expect(sheet).toHaveCount(0);

    await page.getByRole('button', { name: /^Cancelar desligamento/ }).click();
    await expect
      .poll(() => pc.sent('/power').map((body) => body['action']))
      .toEqual(['SHUTDOWN', 'CANCEL_SHUTDOWN']);
    await expect(page.getByRole('button', { name: /^Cancelar desligamento/ })).toHaveCount(0);
  });

  test('suspender também pede confirmação', async ({ page }) => {
    await openPc(page, '/pc/energia');
    await page.getByRole('button', { name: 'Suspender', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Suspender o PC?' });
    await expect(sheet).toBeVisible();
    await sheet.getByRole('button', { name: 'Suspender', exact: true }).click();
    await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'SLEEP', confirm: true }]);
  });

  test('sem a capacidade nova, a tela só mostra as três ações de antes', async ({ page }) => {
    await openPc(page, '/pc/energia');
    await expect(page.locator('.opt-title')).toHaveText([
      'Desligar',
      'Suspender',
      'Mais opções',
      'Bloquear',
    ]);
  });

  test.describe('com um PC que reinicia, hiberna e encerra a sessão', () => {
    test.beforeEach(() => {
      pc.status = {
        ...READY,
        apps: [...READY.apps],
        capabilities: ['pc.power.v2', 'pc.power.hibernate.v1'],
      };
    });

    test('mostra as quatro ações novas e apagar o monitor vale na hora', async ({ page }, info) => {
      await openPc(page, '/pc/energia');
      await expect(page.locator('.opt-title')).toHaveText([
        'Desligar',
        'Suspender',
        'Mais opções',
        'Reiniciar',
        'Bloquear',
        'Desligar o Monitor',
        'Hibernar',
        'Encerrar Sessão',
      ]);
      await openMore(page);
      await screenshot(page, join(SHOTS, `pc-energia-${info.project.name}.png`));
      await page.getByRole('button', { name: 'Desligar o Monitor' }).click();
      await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'MONITOR_OFF' }]);
      await expect(page.getByRole('dialog')).toHaveCount(0);
    });

    for (const [label, code, title] of [
      ['Hibernar', 'HIBERNATE', 'Hibernar o PC?'],
      ['Encerrar Sessão', 'LOGOFF', 'Encerrar a sessão do Windows?'],
    ] as const) {
      test(`${label} pede confirmação e só envia depois dela`, async ({ page }) => {
        await openPc(page, '/pc/energia');
        await openMore(page);
        await page.getByRole('button', { name: label, exact: true }).click();
        const sheet = page.getByRole('dialog', { name: title });
        await expect(sheet).toBeVisible();
        expect(pc.sent('/power')).toEqual([]);
        await sheet.getByRole('button', { name: 'Cancelar', exact: true }).click();
        expect(pc.sent('/power')).toEqual([]);
        await expect(page.locator('app-pc-confirm-sheet')).toHaveCount(0);

        await page.getByRole('button', { name: label, exact: true }).click();
        await page
          .getByRole('dialog', { name: title })
          .getByRole('button', { name: label, exact: true })
          .click();
        await expect.poll(() => pc.sent('/power')).toEqual([{ action: code, confirm: true }]);
        await expect(
          page.getByRole('button', { name: /^Cancelar (desligamento|reinício)/ }),
        ).toHaveCount(0);
      });
    }

    test('reiniciar pede confirmação e oferece cancelar a contagem', async ({ page }) => {
      await openPc(page, '/pc/energia');
      await openMore(page);
      await page.getByRole('button', { name: 'Reiniciar', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: 'Reiniciar o PC?' });
      await expect(sheet).toBeVisible();
      expect(pc.sent('/power')).toEqual([]);
      await sheet.getByRole('button', { name: 'Reiniciar', exact: true }).click();
      await expect.poll(() => pc.sent('/power')).toEqual([{ action: 'RESTART', confirm: true }]);

      await page.getByRole('button', { name: /^Cancelar reinício/ }).click();
      await expect
        .poll(() => pc.sent('/power').map((body) => body['action']))
        .toEqual(['RESTART', 'CANCEL_SHUTDOWN']);
      await expect(page.getByRole('button', { name: /^Cancelar reinício/ })).toHaveCount(0);
    });

    test('a hibernação desligada no PC aparece dentro da folha', async ({ page }) => {
      await openPc(page, '/pc/energia');
      pc.commandFailure = {
        status: 502,
        kind: 'command-failed',
        extra: { agentError: 'hibernation_unavailable' },
      };
      await openMore(page);
      await page.getByRole('button', { name: 'Hibernar', exact: true }).click();
      const sheet = page.getByRole('dialog', { name: 'Hibernar o PC?' });
      await sheet.getByRole('button', { name: 'Hibernar', exact: true }).click();
      await expect(sheet.getByRole('alert')).toHaveText(
        'A hibernação está desligada neste PC. Use Suspender.',
      );
    });

    test('cabe na tela, tem alvos de 44 px e não tem falha de acessibilidade', async ({ page }) => {
      await openPc(page, '/pc/energia');
      await openMore(page);
      await expectNoHorizontalScroll(page);
      expect(await smallTargets(page)).toEqual([]);
      await expectNoA11yViolations(page);
    });
  });

  test('a falha do PC aparece dentro da folha, que continua aberta', async ({ page }) => {
    await openPc(page, '/pc/energia');
    pc.commandFailure = { status: 502, kind: 'command-failed', extra: { agentError: 'failed' } };
    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Desligar o PC?' });
    await sheet.getByRole('button', { name: 'Desligar', exact: true }).click();
    await expect(sheet.getByRole('alert')).toHaveText('O PC não executou o comando.');
    await expect(sheet).toBeVisible();
  });

  test('cabe na tela, a folha tem alvos de 44 px e não tem falha de acessibilidade', async ({
    page,
  }) => {
    await openPc(page, '/pc/energia');
    await expectNoHorizontalScroll(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
    await page.getByRole('button', { name: 'Desligar', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Desligar o PC?' })).toBeVisible();
    await settle(page);
    expect(await smallTargets(page)).toEqual([]);
    await expectNoA11yViolations(page);
  });
});

test.describe('Estados', () => {
  test('PC desconectado: avisa, não mostra controle morto e tenta de novo', async ({ page }) => {
    pc.status = { available: true, online: false, apps: [] };
    await page.goto('/pc');
    await expect(page.getByRole('heading', { name: 'PC Desconectado' })).toBeVisible();
    await expect(page.locator('.pad')).toHaveCount(0);

    pc.status = { ...pc.status, online: true };
    await page.getByRole('button', { name: 'Tentar de Novo' }).click();
    await expect(status(page)).toHaveText('Conectado');
    await expect(page.locator('.pad')).toBeVisible();
  });

  test('sem PC seu com o controle ligado: diz como instalar e ligar', async ({ page }) => {
    pc.status = { available: false, online: false, apps: [] };
    await page.goto('/pc');
    await expect(page.getByRole('heading', { name: 'Nenhum PC Seu Conectado' })).toBeVisible();
    await expect(
      page.getByText('Conecte o PC com um link e um QR: o controle já vem ligado.'),
    ).toBeVisible();
    await expect(page.getByRole('link', { name: 'Conectar o PC' })).toHaveAttribute(
      'href',
      '/conectar',
    );
    await expectNoHorizontalScroll(page);
    await expectNoA11yViolations(page);
  });

  test('o PC que cai no meio do uso muda a tela', async ({ page }) => {
    await openPc(page, '/pc/midia');
    pc.status = { ...pc.status, online: false };
    pc.commandFailure = { status: 503, kind: 'agent-offline' };
    await page.getByRole('button', { name: 'Mudo' }).click();
    await expect(page.getByRole('heading', { name: 'PC Desconectado' })).toBeVisible();
  });

  test('conta sem a permissão volta à Início e nunca chama a API do PC', async ({ page }) => {
    identity.role = 'guest';
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000051',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:training'],
    });
    await page.goto('/pc/tela');
    await expect(page).not.toHaveURL(/\/pc/);
    await expect(page.getByRole('button', { name: 'Como usar a tela do PC' })).toHaveCount(0);
    expect(pc.requests).toEqual([]);
  });

  test('convidada com a permissão do PC usa o módulo', async ({ page }) => {
    identity.role = 'guest';
    identity.guests.push({
      id: '00000000-0000-4000-8000-000000000051',
      displayName: GUEST.displayName,
      email: GUEST.email,
      password: GUEST.password,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:pc'],
    });
    await openPc(page);
    const { x, y } = await padCenter(page);
    await tap(page, x, y);
    await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT' }]);
    expect(pc.denied).toEqual([]);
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

test.describe('Teclas do pc.key.v2', () => {
  /** O agente declarou `pc.key.v2`: a tela repete em lotes, segura o Alt e mostra as teclas novas. */
  test.beforeEach(() => {
    pc.status = { ...READY, apps: [...READY.apps], capabilities: ['pc.key.v2'] };
  });

  const keyBodies = () => pc.sent('/key');
  const releases = () => pc.sent('/key/release');
  const bar = (page: Page) => page.getByRole('group', { name: 'Trocando de janela' });

  async function openSheet(page: Page) {
    await page.getByRole('button', { name: 'Atalhos', exact: true }).first().click();
    const sheet = page.getByRole('dialog', { name: 'Atalhos' });
    await expect(sheet).toBeVisible();
    return sheet;
  }

  /** Trocar janela pela folha de atalhos: o Alt fica segurado e a folha fecha, dando lugar à barra. */
  async function holdAlt(page: Page) {
    const sheet = await openSheet(page);
    await openGroup(sheet, 'Janela');
    await sheet.locator('[data-shortcut="switch-window"]').first().click();
    await expect(bar(page)).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Atalhos' })).toHaveCount(0);
  }

  async function holdDown(page: Page, locator: ReturnType<Page['locator']>) {
    const box = (await locator.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
  }

  test.describe('apagar segurado', () => {
    test('manda lotes com repeat: o primeiro toque é uma tecla só, e soltar para tudo', async ({
      page,
    }) => {
      const posts = trackPosts(page, pc);
      await openPc(page);
      await openKeys(page);
      await holdDown(page, page.getByRole('button', { name: 'Apagar', exact: true }));
      await expect.poll(() => keyBodies().length).toBeGreaterThanOrEqual(3);
      await page.mouse.up();
      await posts.landed('/key');
      const settled = keyBodies().length;
      // Prova de ausência: a repetição roda a cada BATCH_EVERY_MS (120 ms); três rodadas sem pedido novo bastam.
      await page.waitForTimeout(360);
      expect(keyBodies()).toHaveLength(settled);
      const [first, ...batches] = keyBodies();
      expect(first).toEqual({ key: 'BACKSPACE' });
      expect(batches.length).toBeGreaterThanOrEqual(2);
      for (const body of batches) {
        expect(body['key']).toBe('BACKSPACE');
        expect(Number(body['repeat'])).toBeGreaterThanOrEqual(2);
        expect(Number(body['repeat'])).toBeLessThanOrEqual(8);
      }
      // Menos pedidos do que apagadas: é o ponto dos lotes.
      const erased = keyBodies().reduce((sum, body) => sum + Number(body['repeat'] ?? 1), 0);
      expect(erased).toBeGreaterThan(keyBodies().length);
    });

    test('uma seta segurada no painel também repete em lotes', async ({ page }) => {
      await openPc(page);
      await openKeys(page);
      await page.getByRole('button', { name: 'Mais teclas', exact: true }).click();
      const panel = page.getByRole('group', { name: 'Mais teclas' }).last();
      await holdDown(page, panel.getByRole('button', { name: 'Seta para a direita' }));
      await expect.poll(() => keyBodies().length).toBeGreaterThanOrEqual(3);
      await page.mouse.up();
      expect(keyBodies().every((body) => body['key'] === 'RIGHT')).toBe(true);
      expect(
        keyBodies()
          .slice(1)
          .every((body) => Number(body['repeat']) >= 2),
      ).toBe(true);
    });

    test('um agente antigo segue com uma tecla por pedido, sem nenhum repeat', async ({ page }) => {
      pc.status = { ...READY, apps: [...READY.apps] };
      await openPc(page);
      await openKeys(page);
      await holdDown(page, page.getByRole('button', { name: 'Apagar', exact: true }));
      await expect.poll(() => keyBodies().length).toBeGreaterThanOrEqual(3);
      await page.mouse.up();
      expect(keyBodies().every((body) => body['key'] === 'BACKSPACE' && !('repeat' in body))).toBe(
        true,
      );
    });
  });

  test.describe('as teclas novas do painel', () => {
    test('um agente antigo não vê o botão dos dígitos', async ({ page }) => {
      pc.status = { ...READY, apps: [...READY.apps] };
      await openPc(page);
      await openKeys(page);
      await page.getByRole('button', { name: 'Mais teclas', exact: true }).click();
      await expect(page.getByRole('group', { name: 'Mais teclas' }).last()).toBeVisible();
      await expect(page.locator('[data-more-toggle]')).toHaveCount(0);
    });

    test('com pc.key.v2 o painel mostra os dígitos, a pontuação e as especiais, e cada uma sai com o seu código', async ({
      page,
    }) => {
      await openPc(page);
      await openKeys(page);
      await page.getByRole('button', { name: 'Mais teclas', exact: true }).click();
      await page.locator('[data-more-toggle]').click();
      await expect(
        page.getByRole('group', { name: 'Dígitos e outras teclas' }).last(),
      ).toBeVisible();
      const codes = [
        'D1',
        'D0',
        'MINUS',
        'EQUALS',
        'COMMA',
        'PERIOD',
        'INSERT',
        'PRINT_SCREEN',
        'WIN',
        'CAPS_LOCK',
        'APPS',
      ];
      for (const code of codes) await page.locator(`[data-key="${code}"]`).click();
      await expect.poll(keyBodies).toEqual(codes.map((key) => ({ key })));
      // Nenhum controle atrás da barra de abas, e todos com 44 px.
      expect(await hiddenControls(page)).toEqual([]);
      expect(await smallTargets(page)).toEqual([]);
    });
  });

  test.describe('Trocar janela com o Alt segurado', () => {
    test('segura o Alt, cada toque é um Tab (Shift+Tab volta) e Soltar solta', async ({ page }) => {
      await openPc(page);
      await holdAlt(page);
      await expect.poll(keyBodies).toEqual([{ key: 'ALT', action: 'DOWN' }, { key: 'TAB' }]);
      await expect(bar(page).locator('.held')).toHaveText('Alt');
      await bar(page)
        .getByRole('button', { name: /Próxima/ })
        .click();
      await bar(page)
        .getByRole('button', { name: /Anterior/ })
        .click();
      await expect
        .poll(keyBodies)
        .toEqual([
          { key: 'ALT', action: 'DOWN' },
          { key: 'TAB' },
          { key: 'TAB' },
          { key: 'TAB', modifiers: ['SHIFT'] },
        ]);
      // Nada solta o Alt até a pessoa mandar.
      expect(releases()).toEqual([]);
      await bar(page).getByRole('button', { name: 'Soltar' }).click();
      await expect.poll(releases).toEqual([{ key: 'ALT' }]);
      await expect(bar(page)).toHaveCount(0);
    });

    test('Soltar logo depois de Próxima só solta depois do último Tab', async ({ page }) => {
      await openPc(page);
      await holdAlt(page);
      pc.commandDelayMs = 250;
      await bar(page)
        .getByRole('button', { name: /Próxima/ })
        .click();
      await bar(page).getByRole('button', { name: 'Soltar' }).click();
      await expect.poll(releases).toEqual([{ key: 'ALT' }]);
      expect(keyBodies().filter((body) => body['key'] === 'TAB')).toHaveLength(2);
      const order = pc.requests.filter((r) => r.path === '/key' || r.path === '/key/release');
      expect(order.at(-1)?.path).toBe('/key/release');
    });

    test('o painel de teclas tem o botão "Alt+Tab", e a barra que aparece solta', async ({
      page,
    }) => {
      await openPc(page);
      await openKeys(page);
      await page.getByRole('button', { name: 'Mais teclas', exact: true }).click();
      await page.locator('[data-more-toggle]').click();
      await page.locator('[data-switch-window]').click();
      await expect(bar(page)).toBeVisible();
      // O painel dá o lugar à barra.
      await expect(page.locator('app-pc-key-panel')).toHaveCount(0);
      await expect.poll(keyBodies).toEqual([{ key: 'ALT', action: 'DOWN' }, { key: 'TAB' }]);
      await bar(page).getByRole('button', { name: 'Soltar' }).click();
      await expect.poll(releases).toEqual([{ key: 'ALT' }]);
    });

    test('a barra acompanha a pessoa pelas páginas do módulo, e Soltar funciona em qualquer uma', async ({
      page,
    }) => {
      await openPc(page);
      await holdAlt(page);
      await openRemotes(page);
      await expect(bar(page)).toBeVisible();
      // A folga da barra acima das abas vem da altura medida delas (um quadro depois): espera a medida assentar. Uma barra que
      // de fato fica fora (atrás das abas ou além da borda da tela) continua reprovando ao fim do prazo.
      await expect.poll(() => hiddenControls(page)).toEqual([]);
      await bar(page).getByRole('button', { name: 'Soltar' }).click();
      await expect.poll(releases).toEqual([{ key: 'ALT' }]);
    });

    test('com o Alt segurado as teclas da Mídia ficam desligadas e nada sai como Alt+tecla; ao soltar, voltam', async ({
      page,
    }) => {
      await openPc(page);
      await holdAlt(page);
      await expect.poll(keyBodies).toEqual([{ key: 'ALT', action: 'DOWN' }, { key: 'TAB' }]);
      await bottomKey(page, 'media').click();
      await openGroup(page, 'Mais Controles do Vídeo');
      await expect(page.getByRole('button', { name: 'Voltar 10 segundos' })).toBeDisabled();
      await expect(page.locator('[data-shortcut="video-fullscreen"]')).toBeDisabled();
      // O volume e o mudo são comandos de mídia, sem tecla: seguem valendo.
      await expect(page.getByRole('button', { name: 'Mudo', exact: true })).toBeEnabled();
      await page.getByRole('tab', { name: 'Slides', exact: true }).click();
      await expect(page.locator('.half[data-action="next"]')).toBeDisabled();
      await expect(page.getByRole('textbox', { name: 'Número do slide' })).toBeDisabled();
      await page.locator('.half[data-action="next"]').click({ force: true });
      await bar(page).getByRole('button', { name: 'Soltar' }).click();
      await expect.poll(releases).toEqual([{ key: 'ALT' }]);
      await expect(page.locator('.half[data-action="next"]')).toBeEnabled();
      await page.locator('.half[data-action="next"]').click();
      await expect
        .poll(keyBodies)
        .toEqual([{ key: 'ALT', action: 'DOWN' }, { key: 'TAB' }, { key: 'RIGHT' }]);
    });

    test('em um agente antigo "Trocar janela" segue sendo um Alt+Tab de um toque, sem barra', async ({
      page,
    }) => {
      pc.status = { ...READY, apps: [...READY.apps] };
      await openPc(page);
      const sheet = await openSheet(page);
      await openGroup(sheet, 'Janela');
      await sheet.locator('[data-shortcut="switch-window"]').first().click();
      await expect.poll(keyBodies).toEqual([{ key: 'TAB', modifiers: ['ALT'] }]);
      await expect(bar(page)).toHaveCount(0);
      await expect(sheet).toBeVisible();
    });

    test('com o Alt segurado o botão do painel de teclas fica desligado: o painel não abre por cima da barra', async ({
      page,
    }) => {
      await openPc(page);
      await holdAlt(page);
      await openKeys(page);
      const more = page.getByRole('button', { name: 'Mais teclas', exact: true });
      await expect(more).toBeDisabled();
      await bar(page).getByRole('button', { name: 'Soltar' }).click();
      // The tap takes the focus: the row leaves with the phone keyboard before it can be opened again.
      await expect(page.locator('app-pc-action-bar')).toHaveCount(0);
      await openKeys(page);
      await expect(more).toBeEnabled();
    });

    test('depois de Soltar os botões da barra ficam desligados até terminar, e nenhum Tab sai depois', async ({
      page,
    }) => {
      await openPc(page);
      await holdAlt(page);
      pc.commandDelayMs = 300;
      await bar(page).getByRole('button', { name: 'Soltar' }).click();
      await expect(bar(page).getByRole('button', { name: /Próxima/ })).toBeDisabled();
      await expect(bar(page).getByRole('button', { name: /Anterior/ })).toBeDisabled();
      await expect.poll(releases).toEqual([{ key: 'ALT' }]);
      expect(keyBodies().filter((body) => body['key'] === 'TAB')).toHaveLength(1);
    });

    test.describe('o Alt nunca fica preso', () => {
      test('esconder a página (pagehide) solta o Alt', async ({ page }) => {
        await openPc(page);
        await holdAlt(page);
        await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
        await expect.poll(releases).toEqual([{ key: 'ALT' }]);
        await expect(bar(page)).toHaveCount(0);
      });

      test('ir para o segundo plano solta o Alt', async ({ page }) => {
        await openPc(page);
        await holdAlt(page);
        await page.evaluate(() => {
          Object.defineProperty(document, 'visibilityState', {
            value: 'hidden',
            configurable: true,
          });
          document.dispatchEvent(new Event('visibilitychange'));
        });
        await expect.poll(releases).toEqual([{ key: 'ALT' }]);
      });

      test('sair do módulo solta o Alt', async ({ page }) => {
        await openPc(page);
        await holdAlt(page);
        // Navegação de dentro do app (o roteador escuta o popstate): a tela do PC é destruída, sem recarregar a página.
        await page.evaluate(() => {
          history.pushState({}, '', '/');
          window.dispatchEvent(new PopStateEvent('popstate'));
        });
        await expect(page).not.toHaveURL(/\/pc/);
        await expect.poll(releases).toEqual([{ key: 'ALT' }]);
      });

      test('se o aperto do Alt falha, um soltar vai logo em seguida e a barra não fica', async ({
        page,
      }) => {
        await openPc(page);
        pc.commandFailure = { status: 504, kind: 'timeout' };
        pc.failOnly = (request) => request.path === '/key' && request.body?.['action'] === 'DOWN';
        const sheet = await openSheet(page);
        await openGroup(sheet, 'Janela');
        await sheet.locator('[data-shortcut="switch-window"]').first().click();
        await expect.poll(releases).toEqual([{ key: 'ALT' }]);
        await expect(bar(page)).toHaveCount(0);
        // O Tab que vinha atrás do aperto que falhou nunca sai sozinho.
        expect(keyBodies().filter((body) => body['key'] === 'TAB')).toEqual([]);
      });

      test('com o Alt segurado o sinal de vida do mouse segue (o agente não o solta por inatividade)', async ({
        page,
      }) => {
        await openPc(page);
        await holdAlt(page);
        await expect.poll(() => pc.sent('/pointer').length, { timeout: 15_000 }).toBeGreaterThan(0);
        expect(pc.sent('/pointer').every((body) => body['dx'] === 0 && body['dy'] === 0)).toBe(
          true,
        );
      });
    });
  });

  test.describe('o catálogo de atalhos novos', () => {
    const newer = ['zoom-in', 'zoom-out', 'zoom-reset', 'print-screen', 'context-menu'];

    test('um agente antigo não vê zoom, captura de tela, menu de contexto nem um ir ao slide fixado', async ({
      page,
    }) => {
      pc.status = { ...READY, apps: [...READY.apps] };
      await pinOnly(page, ['screenshot', 'slides-goto']);
      await expect(page.locator('.cells.pinned [data-shortcut]')).toHaveCount(1);
      for (const [group, shown, hidden] of [
        ['Sistema', 'search', ['print-screen', 'context-menu']],
        ['Navegador', 'new-tab', ['zoom-in', 'zoom-out', 'zoom-reset']],
      ] as const) {
        await openGroup(page, group);
        await expect(page.locator(`[data-shortcut="${shown}"]`)).toBeVisible();
        for (const id of hidden) {
          await expect(page.locator(`[data-shortcut="${id}"]`)).toHaveCount(0);
        }
      }
      await expect(page.locator('[data-shortcut="screenshot"]')).toBeVisible();
    });

    test('com pc.key.v2 aparecem, e tocar manda a tecla nova com os modificadores', async ({
      page,
    }) => {
      await openPc(page, '/pc/atalhos');
      await openGroup(page, 'Navegador');
      for (const id of newer.slice(0, 3)) await page.locator(`[data-shortcut="${id}"]`).click();
      await openGroup(page, 'Sistema');
      for (const id of newer.slice(3)) await page.locator(`[data-shortcut="${id}"]`).click();
      await expect
        .poll(keyBodies)
        .toEqual([
          { key: 'EQUALS', modifiers: ['CTRL'] },
          { key: 'MINUS', modifiers: ['CTRL'] },
          { key: 'D0', modifiers: ['CTRL'] },
          { key: 'PRINT_SCREEN' },
          { key: 'APPS' },
        ]);
    });

    test('ir ao slide N, fixado: o botão anuncia que abriu, o campo recebe o foco e manda os dígitos e o Enter', async ({
      page,
    }) => {
      await pinOnly(page, ['slides-goto']);
      const cell = page.locator('[data-shortcut="slides-goto"]');
      await expect(cell).toHaveAttribute('aria-expanded', 'false');
      await cell.click();
      await expect(cell).toHaveAttribute('aria-expanded', 'true');
      const field = page.getByLabel('Número do slide');
      await expect(field).toBeFocused();
      await field.fill('12');
      await page.getByRole('button', { name: 'Ir ao Slide' }).last().click();
      await expect.poll(keyBodies).toEqual([{ key: 'D1' }, { key: 'D2' }, { key: 'ENTER' }]);
    });

    test('ir ao slide N, fixado, com um valor inválido mostra o nosso aviso (não o do navegador) e não manda nada', async ({
      page,
    }) => {
      await pinOnly(page, ['slides-goto']);
      await page.locator('[data-shortcut="slides-goto"]').click();
      for (const bad of ['abc', '0', '']) {
        await page.getByLabel('Número do slide').fill(bad);
        await page.getByRole('button', { name: 'Ir ao Slide' }).last().click();
        await expect(page.getByRole('alert')).toContainText('de 1 a 999');
      }
      expect(keyBodies()).toEqual([]);
    });
  });

  test('o título da folha de atalhos, focado por código, não mostra contorno', async ({ page }) => {
    await openPc(page);
    const sheet = await openSheet(page);
    const title = sheet.getByRole('heading', { name: 'Atalhos', exact: true });
    await expect(title).toBeFocused();
    const outline = await title.evaluate((element) => {
      const style = getComputedStyle(element);
      return { style: style.outlineStyle, width: style.outlineWidth };
    });
    expect(outline.style === 'none' || outline.width === '0px').toBe(true);
  });
});

test.describe('Texto colado longo num PC com área de transferência', () => {
  const LONG = 'Um texto longo colado do chat, com acento e emoji 😀 que passa de quarenta letras.';
  const declare = (system?: 'windows' | 'macos') => {
    pc.status = {
      ...READY,
      apps: [...READY.apps],
      capabilities: ['pc.key.v2', 'pc.text.v2', 'pc.text.v3', 'pc.clipboard.v1'],
      ...(system ? { system } : {}),
    };
  };

  async function openKeyboard(page: Page) {
    await openKeys(page);
    const field = page.getByLabel('Digitar no PC');
    await expect(field).toBeFocused();
    return field;
  }

  test('vai inteiro pela área de transferência do PC e um Ctrl+V, sem lotes de texto', async ({
    page,
  }) => {
    declare('windows');
    await openPc(page);
    const field = await openKeyboard(page);
    await page.keyboard.insertText(`${LONG}\nsegunda linha`);
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'V', modifiers: ['CTRL'] }]);
    // No Windows a quebra de linha vai como CRLF, o que os programas dele esperam ao colar.
    expect(pc.sent('/clipboard/write')).toEqual([{ text: `${LONG}\r\nsegunda linha` }]);
    expect(pc.sent('/text')).toEqual([]);
    // A área foi gravada antes de a tecla sair.
    const order = pc.requests
      .filter((r) => r.path === '/clipboard/write' || r.path === '/key')
      .map((r) => r.path);
    expect(order).toEqual(['/clipboard/write', '/key']);
    await expect(field).toBeFocused();
    // O texto curto digitado depois segue ao vivo.
    await page.keyboard.type('ok');
    await expect
      .poll(() =>
        pc
          .sent('/text')
          .map((body) => body['text'])
          .join(''),
      )
      .toBe('ok');
  });

  test('num Mac o colar é ⌘V', async ({ page }) => {
    declare('macos');
    await openPc(page);
    await openKeyboard(page);
    await page.keyboard.insertText(LONG);
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'V', modifiers: ['WIN'] }]);
    expect(pc.sent('/clipboard/write')).toEqual([{ text: LONG }]);
  });

  test('um texto curto colado segue digitado ao vivo, sem tocar na área de transferência', async ({
    page,
  }) => {
    declare('windows');
    await openPc(page);
    await openKeyboard(page);
    await page.keyboard.insertText('palavra curta');
    await expect
      .poll(() =>
        pc
          .sent('/text')
          .map((body) => body['text'])
          .join(''),
      )
      .toBe('palavra curta');
    expect(pc.sent('/clipboard/write')).toEqual([]);
    expect(pc.sent('/key')).toEqual([]);
  });

  test('sem a área de transferência no PC o texto longo vai em lotes, como antes', async ({
    page,
  }) => {
    pc.status = {
      ...READY,
      apps: [...READY.apps],
      capabilities: ['pc.key.v2', 'pc.text.v2', 'pc.text.v3'],
    };
    await openPc(page);
    await openKeyboard(page);
    await page.keyboard.insertText(LONG);
    await expect
      .poll(() =>
        pc
          .sent('/text')
          .map((body) => body['text'])
          .join(''),
      )
      .toBe(LONG);
    expect(pc.sent('/clipboard/write')).toEqual([]);
    expect(pc.sent('/key')).toEqual([]);
  });

  test('se a área de transferência falhar, o texto vai digitado e nenhum Ctrl+V sai', async ({
    page,
  }) => {
    declare('windows');
    pc.commandFailure = { status: 504, kind: 'timeout' };
    pc.failOnly = (request) => request.path === '/clipboard/write';
    await openPc(page);
    await openKeyboard(page);
    await page.keyboard.insertText(LONG);
    await expect
      .poll(() =>
        pc
          .sent('/text')
          .map((body) => body['text'])
          .join(''),
      )
      .toBe(LONG);
    expect(pc.sent('/key')).toEqual([]);
  });
});

test.describe('Texto e cliques do pc.text.v2 e do pc.click.v2', () => {
  const declared = (capabilities: string[]) => {
    pc.status = { ...READY, apps: [...READY.apps], capabilities };
  };
  const edits = () => pc.sent('/text');
  const typedText = () =>
    edits()
      .map((body) => String(body['text'] ?? ''))
      .join('');

  /** Arma o Ctrl pela fileira de teclas, que só existe com o teclado do celular aberto. */
  async function armCtrl(page: Page) {
    const closed = (await page.locator('app-pc-action-bar').count()) === 0;
    await openKeys(page);
    await arm(page, 'Ctrl');
    await expect(page.locator('.armed')).toContainText('Ctrl');
    if (closed) await closeKeys(page);
  }

  async function openKeyboard(page: Page) {
    await openKeys(page);
    const field = page.getByLabel('Digitar no PC');
    await expect(field).toBeFocused();
    return field;
  }

  test.describe('digitação ao vivo num PC com pc.text.v2', () => {
    test.beforeEach(() => declared(['pc.key.v2', 'pc.text.v2']));

    test('apagar é um pedido de texto com o que apagar, sem Backspace por tecla', async ({
      page,
    }) => {
      await openPc(page);
      const field = await openKeyboard(page);
      await field.pressSequentially('abc');
      await expect.poll(typedText).toBe('abc');
      await field.press('Backspace');
      await expect.poll(() => edits().some((body) => body['erase'] === 1)).toBe(true);
      expect(pc.sent('/key')).toEqual([]);
    });

    test('envia a composição antes de concluir e aplica a autocorreção uma vez', async ({
      page,
    }) => {
      await openPc(page);
      const field = await openKeyboard(page);
      const padding = await field.inputValue();
      await field.dispatchEvent('compositionstart');
      for (const value of ['o', 'ol', 'ola']) {
        await field.evaluate((element: HTMLTextAreaElement, nextValue) => {
          element.value = nextValue;
          element.dispatchEvent(
            new InputEvent('input', {
              bubbles: true,
              inputType: 'insertCompositionText',
              isComposing: true,
            }),
          );
        }, padding + value);
        await expect.poll(typedText).toBe(value);
      }
      await field.evaluate((element: HTMLTextAreaElement, nextValue) => {
        element.value = nextValue;
        element.dispatchEvent(
          new InputEvent('input', {
            bubbles: true,
            inputType: 'insertCompositionText',
            isComposing: true,
          }),
        );
        element.dispatchEvent(new CompositionEvent('compositionend', { data: 'olá' }));
      }, padding + 'olá');
      await expect
        .poll(edits)
        .toEqual([{ text: 'o' }, { text: 'l' }, { text: 'a' }, { erase: 1, text: 'á' }]);
    });

    test('uma palavra trocada é um pedido só: apagar e digitar juntos', async ({ page }) => {
      await openPc(page);
      const field = await openKeyboard(page);
      await field.pressSequentially('casa');
      await expect.poll(typedText).toBe('casa');
      const before = edits().length;
      // Selecionar tudo e digitar por cima: a diferença apaga o que havia e digita o novo, num pedido só.
      await field.press('ControlOrMeta+a');
      await page.keyboard.insertText('rua');
      await expect.poll(() => edits().length).toBe(before + 1);
      expect(edits().at(-1)).toEqual({ erase: 4, text: 'rua' });
      expect(pc.sent('/key')).toEqual([]);
    });

    test('um texto colado com várias linhas leva o Enter junto, no pedido do texto', async ({
      page,
    }) => {
      await openPc(page);
      await openKeyboard(page);
      await page.keyboard.insertText('um\ndois');
      await expect.poll(() => edits()).toEqual([{ text: 'um', key: 'ENTER' }, { text: 'dois' }]);
      expect(pc.sent('/key')).toEqual([]);
    });

    test('com a rede lenta uma rajada digitada e apagada custa poucos pedidos', async ({
      page,
    }) => {
      pc.commandDelayMs = 300;
      await openPc(page);
      const field = await openKeyboard(page);
      await field.pressSequentially('abcdefghij', { delay: 20 });
      await expect.poll(typedText).toBe('abcdefghij');
      const before = edits().length;
      // O primeiro apagar sai na hora; os dois seguintes chegam com ele em voo e saem juntos, num pedido só.
      await field.press('Backspace');
      await field.press('Backspace');
      await field.press('Backspace');
      await expect
        .poll(() => edits().reduce((sum, body) => sum + Number(body['erase'] ?? 0), 0))
        .toBe(3);
      expect(edits().length - before).toBeLessThanOrEqual(2);
      expect(pc.sent('/key')).toEqual([]);
    });
  });

  test('num PC sem pc.text.v2 apagar segue sendo uma tecla Backspace por caractere', async ({
    page,
  }) => {
    declared(['pc.key.v2']);
    await openPc(page);
    const field = await openKeyboard(page);
    await field.pressSequentially('ab');
    await expect.poll(typedText).toBe('ab');
    await field.press('Backspace');
    await expect.poll(() => pc.sent('/key')).toEqual([{ key: 'BACKSPACE' }]);
    expect(edits().some((body) => 'erase' in body)).toBe(false);
  });

  test.describe('toques num PC com pc.click.v2', () => {
    test.beforeEach(() => declared(['pc.key.v2', 'pc.click.v2']));

    test('o segundo toque de um toque duplo leva o intervalo medido desde o primeiro', async ({
      page,
    }) => {
      await openPc(page);
      const { x, y } = await padCenter(page);
      await fingers(page, [
        { type: 'down', id: 1, x, y },
        { type: 'up', id: 1, x, y, wait: 40 },
        { type: 'down', id: 1, x: x + 2, y, wait: 90 },
        { type: 'up', id: 1, x: x + 2, y, wait: 40 },
      ]);
      await expect.poll(() => pc.sent('/click').length).toBe(2);
      const [first, second] = pc.sent('/click');
      expect(first).toEqual({ button: 'LEFT' });
      expect(second).toMatchObject({ button: 'LEFT' });
      // O intervalo é entre as duas saídas do dedo: uns 130 ms (a espera real do navegador varia).
      expect(Number(second['gapMs'])).toBeGreaterThanOrEqual(100);
      expect(Number(second['gapMs'])).toBeLessThanOrEqual(300);
    });

    test('com a escolha ligada, o segundo toque rápido é o botão direito, sem intervalo', async ({
      page,
    }) => {
      await openPc(page);
      await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
      const sheet = page.getByRole('dialog', { name: 'Ajustes' });
      await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
      await sheet.getByRole('switch', { name: 'Toque duplo é o botão direito' }).check();
      await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
      await expect(sheet).toHaveCount(0);
      const { x, y } = await padCenter(page);
      await fingers(page, [
        { type: 'down', id: 1, x, y },
        { type: 'up', id: 1, x, y, wait: 40 },
        { type: 'down', id: 1, x: x + 2, y, wait: 90 },
        { type: 'up', id: 1, x: x + 2, y, wait: 40 },
      ]);
      await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT' }, { button: 'RIGHT' }]);
    });

    test('um toque comum não leva intervalo nem modificador', async ({ page }) => {
      await openPc(page);
      const { x, y } = await padCenter(page);
      await tap(page, x, y);
      await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT' }]);
    });

    test('o Ctrl armado vale para o toque (Ctrl+clique) e se solta', async ({ page }) => {
      await openPc(page);
      await armCtrl(page);
      const { x, y } = await padCenter(page);
      await tap(page, x, y);
      await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT', modifiers: ['CTRL'] }]);
      await expect(page.locator('.armed')).toHaveCount(0);
      // O toque seguinte (depois do tempo do toque duplo) já é comum. O tempo é o que se testa: passa de doubleTapMs
      // (300), medido pelo `timeStamp` real dos eventos, que o relógio falso não controla.
      await page.waitForTimeout(350);
      await tap(page, x, y);
      await expect
        .poll(() => pc.sent('/click'))
        .toEqual([{ button: 'LEFT', modifiers: ['CTRL'] }, { button: 'LEFT' }]);
    });

    test('o Ctrl armado vale para os DOIS toques de um toque duplo, e o segundo leva o intervalo', async ({
      page,
    }) => {
      await openPc(page);
      await armCtrl(page);
      const { x, y } = await padCenter(page);
      await fingers(page, [
        { type: 'down', id: 1, x, y },
        { type: 'up', id: 1, x, y, wait: 40 },
        { type: 'down', id: 1, x: x + 2, y, wait: 90 },
        { type: 'up', id: 1, x: x + 2, y, wait: 40 },
      ]);
      await expect.poll(() => pc.sent('/click').length).toBe(2);
      const [first, second] = pc.sent('/click');
      expect(first).toEqual({ button: 'LEFT', modifiers: ['CTRL'] });
      expect(second).toMatchObject({ button: 'LEFT', modifiers: ['CTRL'] });
      expect(Number(second['gapMs'])).toBeGreaterThanOrEqual(100);
      await expect(page.locator('.armed')).toHaveCount(0);
      // Um toque comum depois, fora do tempo do toque duplo, já não leva o Ctrl. Passa de doubleTapMs (300), pelo
      // `timeStamp` real dos eventos.
      await page.waitForTimeout(350);
      await tap(page, x, y);
      await expect.poll(() => pc.sent('/click').length).toBe(3);
      expect(pc.sent('/click')[2]).toEqual({ button: 'LEFT' });
    });

    test('arrastar nunca leva modificador, mesmo com Ctrl armado', async ({ page }) => {
      await openPc(page);
      await armCtrl(page);
      const { x, y } = await padCenter(page);
      await longPress(page, x, y);
      await page.mouse.up();
      await expect
        .poll(() => pc.sent('/click'))
        .toEqual([
          { button: 'LEFT', action: 'DOWN' },
          { button: 'LEFT', action: 'UP' },
        ]);
    });
  });

  test('num PC sem pc.click.v2 o toque sai como sempre e o Ctrl armado segue armado', async ({
    page,
  }) => {
    declared(['pc.key.v2']);
    await openPc(page);
    await armCtrl(page);
    const { x, y } = await padCenter(page);
    await fingers(page, [
      { type: 'down', id: 1, x, y },
      { type: 'up', id: 1, x, y, wait: 40 },
      { type: 'down', id: 1, x: x + 2, y, wait: 90 },
      { type: 'up', id: 1, x: x + 2, y, wait: 40 },
    ]);
    await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'LEFT' }, { button: 'LEFT' }]);
    await expect(page.locator('.armed')).toContainText('Ctrl');
  });
});

test.describe('Gestos de três dedos', () => {
  /** Três dedos lado a lado que andam juntos `dx`, `dy` pixels. */
  async function swipe(page: Page, dx: number, dy: number) {
    const { x, y } = await padCenter(page);
    const ids = [1, 2, 3];
    const offsets = [-40, 0, 40];
    const steps: FingerStep[] = ids.map((id, i) => ({ type: 'down', id, x: x + offsets[i], y }));
    const moves = 8;
    for (let step = 1; step <= moves; step++) {
      ids.forEach((id, i) =>
        steps.push({
          type: 'move',
          id,
          x: x + offsets[i] + (dx * step) / moves,
          y: y + (dy * step) / moves,
          ...(i === 0 ? { wait: 16 } : {}),
        }),
      );
    }
    ids.forEach((id, i) =>
      steps.push({
        type: 'up',
        id,
        x: x + offsets[i] + dx,
        y: y + dy,
        ...(i === 0 ? { wait: 16 } : {}),
      }),
    );
    await fingers(page, steps);
  }

  async function turnOn(page: Page) {
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const sheet = page.getByRole('dialog', { name: 'Ajustes' });
    await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
    await sheet.getByRole('switch', { name: 'Gestos de três dedos' }).click();
    await sheet.getByRole('button', { name: 'Fechar' }).click();
    await expect(sheet).toHaveCount(0);
  }

  test('vêm desligados: três dedos andando não trocam de janela, rolam como sempre', async ({
    page,
  }) => {
    await openPc(page);
    await swipe(page, 0, 120);
    await expect.poll(() => pc.sent('/pointer').length).toBeGreaterThan(0);
    expect(pc.sent('/pointer').some((body) => Number(body['scrollY']) !== 0)).toBe(true);
    expect(pc.sent('/key')).toEqual([]);
  });

  test('vêm desligados: o toque de três dedos segue sendo o clique do meio', async ({ page }) => {
    await openPc(page);
    const { x, y } = await padCenter(page);
    await fingers(page, [
      { type: 'down', id: 1, x: x - 40, y },
      { type: 'down', id: 2, x, y },
      { type: 'down', id: 3, x: x + 40, y },
      { type: 'up', id: 1, x: x - 40, y, wait: 40 },
      { type: 'up', id: 2, x, y },
      { type: 'up', id: 3, x: x + 40, y },
    ]);
    await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'MIDDLE' }]);
    expect(pc.sent('/key')).toEqual([]);
  });

  test('ligados nos ajustes, cada deslize vira o atalho do Windows, uma vez só', async ({
    page,
  }, info) => {
    await openPc(page);
    await turnOn(page);
    await swipe(page, 120, 0);
    await swipe(page, -120, 0);
    await swipe(page, 0, -120);
    await swipe(page, 0, 120);
    await expect
      .poll(() => pc.sent('/key'))
      .toEqual([
        { key: 'TAB', modifiers: ['ALT'] },
        { key: 'TAB', modifiers: ['ALT', 'SHIFT'] },
        { key: 'TAB', modifiers: ['WIN'] },
        { key: 'D', modifiers: ['WIN'] },
      ]);
    expect(pc.sent('/pointer')).toEqual([]);
    expect(pc.sent('/click')).toEqual([]);
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    await page
      .getByRole('dialog', { name: 'Ajustes' })
      .getByRole('button', { name: 'Mais Ajustes' })
      .click();
    await settle(page);
    await screenshot(page, join(SHOTS, `pc-tres-dedos-${info.project.name}.png`));
  });

  test('ligados, o toque de três dedos continua sendo o clique do meio', async ({ page }) => {
    await openPc(page);
    await turnOn(page);
    const { x, y } = await padCenter(page);
    await fingers(page, [
      { type: 'down', id: 1, x: x - 40, y },
      { type: 'down', id: 2, x, y },
      { type: 'down', id: 3, x: x + 40, y },
      { type: 'up', id: 1, x: x - 40, y, wait: 40 },
      { type: 'up', id: 2, x, y },
      { type: 'up', id: 3, x: x + 40, y },
    ]);
    await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'MIDDLE' }]);
    expect(pc.sent('/key')).toEqual([]);
  });
});

test.describe('Pinça e volume absoluto', () => {
  const declared = (capabilities: string[], volume: PcMock['status']['volume'] = null) => {
    pc.status = { ...READY, apps: [...READY.apps], capabilities, volume };
  };
  const zoomed = () => pc.sent('/zoom').reduce((sum, body) => sum + Number(body['steps']), 0);

  /** Dois dedos que se afastam (ou se aproximam) sem o centro sair do lugar. */
  async function pinch(page: Page, from: number, to: number) {
    const { x, y } = await padCenter(page);
    const steps: FingerStep[] = [
      { type: 'down', id: 1, x: x - from / 2, y },
      { type: 'down', id: 2, x: x + from / 2, y },
    ];
    const moves = 10;
    for (let step = 1; step <= moves; step++) {
      const gap = from + ((to - from) * step) / moves;
      steps.push({ type: 'move', id: 1, x: x - gap / 2, y, wait: 16 });
      steps.push({ type: 'move', id: 2, x: x + gap / 2, y });
    }
    steps.push({ type: 'up', id: 1, x: x - to / 2, y, wait: 16 });
    steps.push({ type: 'up', id: 2, x: x + to / 2, y });
    await fingers(page, steps);
  }

  test('a pinça com o PC que entende o zoom manda os passos, e não rola, não clica nem move', async ({
    page,
  }) => {
    declared(['pc.pointer.zoom.v1']);
    await openPc(page);
    await pinch(page, 80, 280); // 200 px a mais, 24 px por passo
    await expect.poll(zoomed).toBe(8);
    expect(pc.sent('/zoom').every((body) => Number(body['steps']) > 0)).toBe(true);
    await pinch(page, 200, 80); // fecha: 120 px a menos
    await expect.poll(zoomed).toBe(8 - 5);
    expect(pc.sent('/click')).toEqual([]);
    expect(pc.sent('/pointer')).toEqual([]);
  });

  test('com o PC que entende o zoom a rolagem de dois dedos segue igual: rola e não dá zoom', async ({
    page,
  }) => {
    declared(['pc.pointer.zoom.v1']);
    await openPc(page);
    const { x, y } = await padCenter(page);
    const steps: FingerStep[] = [
      { type: 'down', id: 1, x: x - 30, y },
      { type: 'down', id: 2, x: x + 30, y },
    ];
    for (let step = 1; step <= 8; step++) {
      steps.push({ type: 'move', id: 1, x: x - 30 + step * 2, y: y + step * 14, wait: 16 });
      steps.push({ type: 'move', id: 2, x: x + 30 + step * 2, y: y + step * 14 });
    }
    steps.push({ type: 'up', id: 1, x: x - 30, y: y + 112, wait: 200 });
    steps.push({ type: 'up', id: 2, x: x + 30, y: y + 112 });
    await fingers(page, steps);
    await expect.poll(() => pc.sent('/pointer').length).toBeGreaterThan(0);
    expect(pc.sent('/pointer').some((body) => Number(body['scrollY']) !== 0)).toBe(true);
    expect(pc.sent('/zoom')).toEqual([]);
  });

  test('um toque rápido de dois dedos segue sendo o clique direito com o zoom ligado', async ({
    page,
  }) => {
    declared(['pc.pointer.zoom.v1']);
    await openPc(page);
    const { x, y } = await padCenter(page);
    await fingers(page, [
      { type: 'down', id: 1, x: x - 30, y },
      { type: 'down', id: 2, x: x + 30, y },
      { type: 'up', id: 1, x: x - 30, y, wait: 40 },
      { type: 'up', id: 2, x: x + 30, y },
    ]);
    await expect.poll(() => pc.sent('/click')).toEqual([{ button: 'RIGHT' }]);
    expect(pc.sent('/zoom')).toEqual([]);
  });

  test('num PC sem o zoom a pinça não manda nada e a tela é a de sempre (sem o ajuste da pinça)', async ({
    page,
  }) => {
    declared(['pc.key.v2']);
    await openPc(page);
    await pinch(page, 80, 280);
    // Prova de ausência: o zoom sairia no próprio movimento da pinça (sem timer); a janela cobre a ida até o simulador.
    await page.waitForTimeout(150);
    expect(pc.sent('/zoom')).toEqual([]);
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const sheet = page.getByRole('dialog', { name: 'Ajustes' });
    await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
    await expect(sheet.getByRole('switch', { name: 'Inverter rolagem' })).toBeVisible();
    await expect(sheet.getByRole('switch', { name: 'Pinça para zoom' })).toHaveCount(0);
  });

  test('com o zoom a pinça se desliga nos ajustes', async ({ page }) => {
    declared(['pc.pointer.zoom.v1']);
    await openPc(page);
    await page.getByRole('button', { name: 'Ajustes do touchpad' }).click();
    const sheet = page.getByRole('dialog', { name: 'Ajustes' });
    await sheet.getByRole('button', { name: 'Mais Ajustes' }).click();
    const toggle = sheet.getByRole('switch', { name: 'Pinça para zoom' });
    await expect(toggle).toBeChecked();
    await toggle.uncheck();
    await sheet.getByRole('button', { name: 'Fechar', exact: true }).click();
    await pinch(page, 80, 280);
    // Prova de ausência: o zoom sairia no próprio movimento da pinça (sem timer); a janela cobre a ida até o simulador.
    await page.waitForTimeout(150);
    expect(pc.sent('/zoom')).toEqual([]);
  });

  const volume = (page: Page) => page.locator('app-pc-volume .value');

  test('a barra do volume mostra o nível do PC, e tocar, arrastar ou o teclado pedem um nível exato', async ({
    page,
  }) => {
    declared(['pc.volume.v1'], { level: 37, muted: false });
    await openPc(page, '/pc/midia');
    const level = volume(page);
    await expect(level).toHaveText('37%');
    await expect(page.getByRole('button', { name: 'Diminuir o volume' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Aumentar o volume' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Mudo' })).toBeVisible();

    await page.getByRole('slider', { name: 'Volume' }).fill('62');
    await expect.poll(() => pc.sent('/volume')).toEqual([{ level: 62 }]);
    await expect(level).toHaveText('62%');
    expect(pc.seqs('/volume')).toEqual([expect.any(Number)]);

    const bar = (await page.locator('app-pc-volume .bar').boundingBox())!;
    const y = bar.y + bar.height / 2;
    await tap(page, bar.x + bar.width / 2, y);
    await expect(level).toHaveText('50%');
    await page.mouse.move(bar.x + bar.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(bar.x - 20, y, { steps: 6 });
    await page.mouse.up();
    await expect(level).toHaveText('0%');
    await expect.poll(() => pc.sent('/volume').at(-1)).toEqual({ level: 0 });
    expect(pc.sent('/media')).toEqual([]);
  });

  test('o nível mostra o mudo, e as teclas relativas atualizam o número', async ({ page }) => {
    declared(['pc.volume.v1'], { level: 20, muted: true });
    await openPc(page, '/pc/midia');
    await expect(volume(page)).toHaveText('20% · mudo');
    // O agente avisa o nível novo; a tela o lê de novo depois da tecla.
    pc.status.volume = { level: 24, muted: false };
    await page.getByRole('button', { name: 'Aumentar o volume' }).click();
    await expect.poll(() => pc.sent('/media')).toEqual([{ action: 'VOLUME_UP' }]);
    await expect(volume(page)).toHaveText('24%');
  });

  test('um PC com o volume mas sem leitura ainda não mostra nível, e arrastar manda passos', async ({
    page,
  }) => {
    declared(['pc.volume.v1'], null);
    await openPc(page, '/pc/midia');
    await expect(volume(page)).toHaveText('Volume');
    await expect(page.getByRole('slider')).toHaveCount(0);
    const strip = (await page.locator('.strip').boundingBox())!;
    await page.mouse.move(strip.x + 20, strip.y + 20);
    await page.mouse.down();
    await page.mouse.move(strip.x + 90, strip.y + 20, { steps: 5 });
    await page.mouse.up();
    await expect.poll(() => pc.sent('/media').length).toBeGreaterThan(0);
    expect(pc.sent('/media').every((body) => body['action'] === 'VOLUME_UP')).toBe(true);
    expect(pc.sent('/volume')).toEqual([]);
  });

  test('num PC sem o volume absoluto não há nível nem número: só a palavra e os passos', async ({
    page,
  }) => {
    declared(['pc.key.v2']);
    await openPc(page, '/pc/midia');
    await expect(page.getByRole('button', { name: 'Aumentar o volume' })).toBeVisible();
    await expect(page.locator('app-pc-volume .strip')).toBeVisible();
    await expect(volume(page)).toHaveText('Volume');
    await expect(page.getByRole('slider')).toHaveCount(0);
  });
});

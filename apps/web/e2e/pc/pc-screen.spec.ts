import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import type { IdentityMock } from '../auth/identity-mock';
import { GUEST, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import type { PcMock } from './pc-mock';
import { mockPcApi } from './pc-mock';
import {
  closeRtcScreen,
  injectRtcScreenFrame,
  injectRtcScreenMonitors,
  installFakeRtc,
} from './rtc-fake';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let pc: PcMock;

const TWO_MONITORS = [
  { id: 1, primary: true, width: 1920, height: 1080 },
  { id: 2, primary: false, width: 1280, height: 1024 },
];

/** Mouse or Tela: the switch under the remote header (only when the screen can be seen). */
const switcher = (page: Page) => page.getByRole('navigation', { name: 'Mouse ou tela' });
/** The round keys at the bottom of the remote. */
const bottomKeys = (page: Page) => page.locator('app-pc-bottom-keys .key .label');
const BOTTOM_KEYS = ['Teclado', 'Setas', 'Atalhos', 'Mídia', 'Transferência'];
/** The screen area while it has no image: all of it is the button. */
const askArea = (page: Page) => page.getByRole('button', { name: 'Tentar abrir a tela do PC' });
/** The screen session opened (the offer that hangs from the direct channel). */
const screenOffered = () => pc.sent('/rtc/offer').some((body) => body['parentSessionId']);

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status = {
    ...pc.status,
    capabilities: ['pc.clipboard.v1', 'pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'],
  };
  await mockTvApi(context, identity);
  await installFakeEventSource(page);
  await installFakeRtc(page);
});

function criticalViolations(
  violations: { id: string; impact?: string | null; nodes: { target: unknown[] }[] }[],
) {
  return violations
    .filter((v) => v.impact === 'critical' || v.impact === 'serious')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`);
}

/** Abre a rota /pc/tela (a tela abre sozinha) e injeta os monitores e o quadro simulado. */
async function openPcScreen(page: Page): Promise<void> {
  await page.goto('/pc/tela');
  await expect(page.getByRole('heading', { level: 1, name: 'PC' })).toBeVisible();

  await injectRtcScreenMonitors(page, TWO_MONITORS);
  await injectRtcScreenFrame(page, 640, 360, 1);

  await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Monitor 1' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Monitor 2' })).toBeVisible();
  await settle(page);
}

test.describe('tela do PC (/pc/tela)', () => {
  test('abre no Mouse para o dono, troca para a Tela e mantém as demais telas acessíveis', async ({
    page,
  }) => {
    await page.goto('/pc', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/pc\/?$/);
    await expect(page.locator('app-pc-mouse-page')).toBeVisible();
    await expect(switcher(page).getByRole('link')).toHaveText(['Mouse', 'Tela']);
    await expect(switcher(page).locator('[aria-current="page"]')).toHaveText('Mouse');
    await expect(bottomKeys(page)).toHaveText(BOTTOM_KEYS);

    await switcher(page).getByRole('link', { name: 'Tela' }).click();
    await expect(page).toHaveURL(/\/pc\/tela$/);
    await expect(switcher(page).locator('[aria-current="page"]')).toHaveText('Tela');
    await expect(page.locator('app-pc-screen-page.shown')).toBeVisible();
    await expect.poll(screenOffered).toBe(true);

    await page.goBack();
    await expect(page).toHaveURL(/\/pc\/?$/);
    await expect(switcher(page).locator('[aria-current="page"]')).toHaveText('Mouse');
    await expect(page.locator('app-pc-screen-page.shown')).toHaveCount(0);

    const directLinks = [
      ['/pc/mouse', 'PC'],
      ['/pc/atalhos', 'Atalhos'],
      ['/pc/midia', 'Mídia'],
      ['/pc/energia', 'Energia do PC'],
      ['/pc/area-de-transferencia', 'Área de Transferência'],
      ['/pc/controles', 'Controles de Apps'],
    ];
    for (const [path, title] of directLinks) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL((url) => url.pathname === path);
      await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
    }

    await page.goto('/pc/mais', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/pc\/?$/);
    await expect(page.locator('app-pc-mouse-page')).toBeVisible();

    await page.goto('/pc/teclado', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/pc\/?\?teclado=1$/);
    await expect(page.locator('app-pc-mouse-page')).toBeVisible();
    await expect(switcher(page).locator('[aria-current="page"]')).toHaveText('Mouse');
  });

  test('mantém o Mouse como entrada para quem tem acesso ao PC sem acesso à tela', async ({
    page,
  }) => {
    identity.role = 'guest';
    identity.guests.push({
      ...GUEST,
      id: '00000000-0000-4000-8000-000000000051',
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:pc'],
    });

    for (const path of ['/pc', '/pc/tela']) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL(/\/pc\/?$/);
      await expect(page.locator('app-pc-mouse-page')).toBeVisible();
      await expect(bottomKeys(page)).toHaveText(BOTTOM_KEYS);
      await expect(switcher(page)).toHaveCount(0);
    }
    expect(pc.sent('/rtc/offer').some((body) => body['parentSessionId'])).toBe(false);
    await expect(page.getByRole('button', { name: 'Como usar a tela do PC' })).toHaveCount(0);
  });

  test('abre a tela e o tour para o convidado com a permissão da tela no próprio PC', async ({
    page,
  }) => {
    const guestId = '00000000-0000-4000-8000-000000000052';
    identity.role = 'guest';
    identity.guests.push({
      ...GUEST,
      id: guestId,
      createdAt: '2026-10-19T15:00:00Z',
      disabledAt: null,
      permissions: ['module:pc', 'pc:screen'],
    });

    await page.goto('/pc', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/pc\/?$/);
    await switcher(page).getByRole('link', { name: 'Tela' }).click();
    await expect(switcher(page).locator('[aria-current="page"]')).toHaveText('Tela');
    await openPcScreen(page);
    expect(pc.sent('/rtc/offer').some((body) => body['parentSessionId'])).toBe(true);
  });

  test('não mostra o botão de informação entre as abas e os controles da tela', async ({
    page,
  }) => {
    await openPcScreen(page);
    await expect(page.getByRole('button', { name: 'Como usar a tela do PC' })).toHaveCount(0);
    await expect(page.locator('app-pc-screen-page app-quick-tour')).toHaveCount(0);
  });

  test('mantém o Mouse como entrada quando o PC não oferece visualização', async ({ page }) => {
    pc.status = { ...pc.status, capabilities: ['pc.clipboard.v1', 'pc.rtc.v1'] };
    await page.goto('/pc', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL(/\/pc\/?$/);
    await expect(page.locator('app-pc-mouse-page')).toBeVisible();
    await expect(bottomKeys(page)).toHaveText(BOTTOM_KEYS);
    await expect(switcher(page)).toHaveCount(0);
  });

  test('exibe a imagem sem os controles de toque quando o PC só oferece visualização', async ({
    page,
  }) => {
    pc.status = { ...pc.status, capabilities: ['pc.rtc.v1', 'pc.screen.v1'] };
    await openPcScreen(page);
    await expect(switcher(page).locator('[aria-current="page"]')).toHaveText('Tela');
    await expect(page.getByRole('group', { name: 'Toque na tela' })).toHaveCount(0);
  });

  test('a Tela explica a aprovação pendente, sem botão, e abre sozinha após a aprovação', async ({
    page,
  }) => {
    pc.rtcOfferFailure = { status: 403, kind: 'pc-device-pending' };
    pc.commandFailure = { status: 403, kind: 'pc-device-pending' };
    pc.failOnly = (request) => request.path === '/pointer';
    await page.goto('/pc/tela');
    await expect(page).toHaveURL(/\/pc\/tela$/);
    const retry = page
      .locator('app-pc-screen-page')
      .getByRole('button', { name: 'Tentar de Novo' });
    const hint = page.getByText('Para ver a tela, aprove este aparelho no PC.');
    await expect(hint).toBeVisible();
    await expect(retry).toHaveCount(0);
    // A tap on the area asks the PC again.
    await askArea(page).click();
    await expect.poll(() => pc.sent('/pointer').length).toBe(1);
    // The answer comes over the page, with its button: the line under the area gives way instead of staying behind it.
    await expect(page.getByRole('alert')).toContainText('Clique em Sim na pergunta aberta no PC');
    await expect(hint).toHaveCount(0);
    expect(pc.sent('/rtc/offer').some((body) => body['parentSessionId'])).toBe(false);

    pc.commandFailure = null;
    pc.rtcOfferFailure = null;
    await askArea(page).click();
    await expect(hint).toHaveCount(0);
    await expect.poll(screenOffered).toBe(true);
  });

  for (const { name, kind, text } of [
    {
      name: 'o aparelho ainda é desconhecido',
      kind: 'pc-device-unknown',
      text: 'O PC ainda não reconheceu este aparelho. Toque na tela para tentar de novo.',
    },
    {
      name: 'o aparelho foi recusado no PC',
      kind: 'pc-device-denied',
      text: 'O PC não permitiu este aparelho a ver a tela. Em uma hora, toque na tela para tentar de novo.',
    },
    {
      name: 'o servidor recusou o acesso',
      kind: 'pc-direct-forbidden',
      text: 'O servidor não liberou a visualização da tela do PC para esta conta.',
    },
  ]) {
    test(`explica a recusa do canal direto quando ${name}`, async ({ page }) => {
      pc.rtcOfferFailure = { status: 403, kind };
      await page.goto('/pc/tela');

      await expect(page.getByText(text, { exact: true })).toBeVisible();
      await expect(page.locator('app-pc-screen-page .shell > button')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Tentar de Novo' })).toHaveCount(0);
    });
  }

  const refusals = [
    {
      name: 'o servidor não libera a visualização',
      failure: { status: 403, kind: 'pc-direct-forbidden' },
      text: 'O servidor não liberou a visualização da tela do PC para esta conta.',
    },
    {
      name: 'o dono recusa o aparelho no PC',
      failure: { status: 403, kind: 'pc-device-denied' },
      text: 'O PC não permitiu este aparelho a ver a tela.',
    },
    {
      name: 'o aparelho ainda aguarda aprovação',
      failure: { status: 403, kind: 'pc-device-pending' },
      text: 'Para ver a tela, aprove este aparelho no PC.',
    },
  ];

  for (const refusal of refusals) {
    test(`mostra a mensagem certa quando ${refusal.name}`, async ({ page }) => {
      pc.screenOfferFailure = refusal.failure;
      await page.goto('/pc/tela');
      await expect(page.locator('.notice')).toContainText(refusal.text);
      await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeHidden();
      expect(screenOffered()).toBe(true);
      await expect(askArea(page)).toBeVisible();
    });
  }

  test('uma oferta que falha não escreve nada e é pedida de novo sozinha', async ({ page }) => {
    pc.screenOfferFailure = { status: 409, kind: 'pc-direct-revoked' };
    await page.goto('/pc/tela');
    await expect(askArea(page).locator('svg')).toBeVisible();
    await expect(page.locator('app-pc-screen-page .note')).toHaveCount(0);
    const offers = () => pc.sent('/rtc/offer').filter((body) => body['parentSessionId']).length;
    await expect.poll(offers).toBeGreaterThan(2);

    pc.screenOfferFailure = null;
    await injectRtcScreenMonitors(page, TWO_MONITORS);
    await injectRtcScreenFrame(page, 640, 360, 1);
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
    await expect(askArea(page)).toHaveCount(0);
  });

  test('a falha de salvar a imagem é dita uma vez e sai sozinha', async ({ page }) => {
    await openPcScreen(page);
    await page.evaluate(() => {
      HTMLCanvasElement.prototype.toBlob = (done) => done(null);
    });
    await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
    await page.getByRole('button', { name: 'Tela Cheia', exact: true }).click();
    await page.getByRole('button', { name: 'Salvar Imagem' }).click();
    const note = page.locator('app-pc-screen-page .note');
    await expect(note).toHaveText(['Não foi possível salvar a imagem.']);
    // No arrow of the keys in full screen, so no room kept for it under the line.
    await settle(page);
    const { y, height } = (await note.boundingBox())!;
    expect(page.viewportSize()!.height - y - height).toBeLessThanOrEqual(12);
    await expect(note).toHaveCount(0, { timeout: 8_000 });
  });

  test('a imagem entra por baixo da espera, que se apaga, e sem movimento entra de uma vez', async ({
    page,
  }) => {
    const covers = () =>
      page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { __covers: string[] }).__covers = seen;
        document.addEventListener('animationstart', (event) => {
          if ((event.target as Element).classList.contains('cover')) seen.push(event.animationName);
        });
      });
    const seen = () =>
      page.evaluate(() => (window as unknown as { __covers: string[] }).__covers.length);
    for (const [reducedMotion, times] of [
      ['no-preference', 1],
      ['reduce', 0],
    ] as const) {
      await page.emulateMedia({ reducedMotion });
      await page.goto('/pc/tela');
      await expect(page.locator('app-pc-screen-page .loading')).toBeVisible();
      await covers();
      await injectRtcScreenMonitors(page, TWO_MONITORS);
      await injectRtcScreenFrame(page, 640, 360, 1);
      await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
      await expect(page.locator('app-pc-screen-page .cover')).toHaveCount(0);
      expect(await seen(), reducedMotion).toBe(times);
    }
  });

  test('mostra os gestos da tela no modo em uso, pelo menu do controle', async ({ page }) => {
    await openPcScreen(page);
    const tips = async () => {
      await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
      await page
        .getByRole('dialog', { name: 'Mais opções' })
        .getByRole('button', { name: 'Gestos', exact: true })
        .click();
      // The menu closes before the gestures sheet is checked (no fading sheet behind it).
      await expect(page.getByRole('dialog', { name: 'Mais opções' })).toHaveCount(0);
    };

    await tips();
    const sheet = page.getByRole('dialog', { name: 'Gestos' });
    await expect(sheet).toBeVisible();
    await expect(sheet.getByText('Dois toques', { exact: true })).toBeVisible();
    await expect(sheet.getByText('Zoom na imagem')).toBeVisible();
    // Each line of the sheet fades in after the one before: the contrast is the one of the sheet at rest.
    await settle(page);
    const axe = await new AxeBuilder({ page }).include('app-pc-screen-tips-sheet').analyze();
    expect(criticalViolations(axe.violations)).toEqual([]);
    await sheet.getByRole('button', { name: 'Fechar' }).click();
    await expect(sheet).toBeHidden();

    // No touchpad a folha troca para os gestos de touchpad.
    await page.getByRole('button', { name: 'Touchpad' }).click();
    await tips();
    await expect(sheet.getByText('Arrastar um dedo')).toBeVisible();
    await expect(sheet.getByText('Dois toques')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
  });

  test('abre a rota, injeta dois monitores e um quadro e exibe os controles', async ({ page }) => {
    await openPcScreen(page);

    const monitor1 = page.getByRole('button', { name: 'Monitor 1' });
    const monitor2 = page.getByRole('button', { name: 'Monitor 2' });
    const mouse = page.getByRole('button', { name: 'Touchpad' });

    // Monitor primário vem selecionado por padrão.
    await expect(monitor1).toHaveAttribute('aria-pressed', 'true');
    await expect(monitor2).toHaveAttribute('aria-pressed', 'false');
    await expect(mouse).toHaveAttribute('aria-pressed', 'false');
    await expect(page.locator('app-pc-screen-page .tools')).toHaveCount(0);

    // Seleciona o segundo monitor.
    await monitor2.click();
    await expect(monitor1).toHaveAttribute('aria-pressed', 'false');
    await expect(monitor2).toHaveAttribute('aria-pressed', 'true');

    // Ir ao Mouse e voltar não reabre a tela: a sessão segue aberta por baixo, com o monitor escolhido.
    const offers = pc.sent('/rtc/offer').length;
    await switcher(page).getByRole('link', { name: 'Mouse' }).click();
    await expect(page.locator('app-pc-mouse-page')).toBeVisible();
    await expect(page.locator('app-pc-screen-page.shown')).toHaveCount(0);
    await switcher(page).getByRole('link', { name: 'Tela' }).click();
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
    await expect(monitor2).toHaveAttribute('aria-pressed', 'true');
    expect(pc.sent('/rtc/offer').length).toBe(offers);
  });

  test('reconecta a tela sozinha quando a sessão cai, com a última imagem e o mesmo monitor', async ({
    page,
  }) => {
    await openPcScreen(page);
    await page.getByRole('button', { name: 'Monitor 2' }).click();
    const offers = () => pc.sent('/rtc/offer').filter((body) => body['parentSessionId']).length;
    const before = offers();

    await closeRtcScreen(page);
    const status = page.locator('app-pc-screen-page .reconnecting');
    await expect(status).toHaveText('Reconectando');
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
    await expect(page.locator('app-pc-screen-page .loading')).toHaveCount(0);
    await expect.poll(offers).toBe(before + 1);

    await injectRtcScreenMonitors(page, TWO_MONITORS);
    await injectRtcScreenFrame(page, 640, 360, 2);
    await expect(status).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Monitor 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    // Nothing for the person to do: the manual reconnect is only the fallback after the attempts run out.
    await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
    await expect(
      page
        .getByRole('dialog', { name: 'Mais opções' })
        .getByRole('button', { name: 'Reconectar a Tela' }),
    ).toHaveCount(0);
  });

  const viewports = [
    { name: '390x664 (celular compacto)', width: 390, height: 664 },
    { name: '411x800 (celular padrão)', width: 411, height: 800 },
  ];

  for (const vp of viewports) {
    test(`acessibilidade (axe sem violações críticas) no viewport ${vp.name}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openPcScreen(page);

      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(criticalViolations(violations)).toEqual([]);
    });

    test(`navegabilidade por teclado e ausência de rolagem horizontal no viewport ${vp.name}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await openPcScreen(page);

      // Não deve apresentar rolagem horizontal com a tela ativa.
      await expectNoHorizontalScroll(page);

      const monitor1 = page.getByRole('button', { name: 'Monitor 1' });
      const monitor2 = page.getByRole('button', { name: 'Monitor 2' });
      const mouse = page.getByRole('button', { name: 'Touchpad' });

      // Inicia navegação por teclado na tecla do mouse, no canto da imagem.
      await mouse.focus();
      await expect(mouse).toBeFocused();

      // Tab avança para os pontos dos monitores, ao lado dela.
      await page.keyboard.press('Tab');
      await expect(monitor1).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(monitor2).toBeFocused();

      // Enter seleciona o Monitor 2 via teclado.
      await page.keyboard.press('Enter');
      await expect(monitor2).toHaveAttribute('aria-pressed', 'true');
      await expect(monitor1).toHaveAttribute('aria-pressed', 'false');

      // Tab avança para o campo de digitar no PC (o teclado e a tela cheia moram nas teclas de baixo e no menu).
      await page.keyboard.press('Tab');
      await expect(page.getByLabel('Digitar no PC')).toBeFocused();

      // Garante novamente a ausência de rolagem horizontal após interações por teclado.
      await expectNoHorizontalScroll(page);
    });
  }
});

import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import type { IdentityMock } from '../auth/identity-mock';
import { GUEST, OWNER_ID, mockIdentityApi } from '../auth/identity-mock';
import { expect, expectNoHorizontalScroll, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import type { PcMock } from './pc-mock';
import { mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc } from './rtc-fake';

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
const BOTTOM_KEYS = ['Teclado', 'Atalhos', 'Mídia', 'Transferência'];
/** The screen session opened (the offer that hangs from the direct channel). */
const screenOffered = () => pc.sent('/rtc/offer').some((body) => body['parentSessionId']);

test.beforeEach(async ({ context, page }) => {
  identity = await mockIdentityApi(context);
  identity.loggedIn = true;
  pc = await mockPcApi(context, identity);
  pc.status = {
    ...pc.status,
    capabilities: ['pc.rtc.v1', 'pc.screen.v1', 'pc.abs.v1'],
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
    await expect(page.getByRole('button', { name: 'Ver a tela' })).toHaveCount(0);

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
      ['/pc/mais', 'Mais opções'],
      ['/pc/energia', 'Energia do PC'],
      ['/pc/area-de-transferencia', 'Área de transferência'],
      ['/pc/controles', 'Controles de apps'],
    ];
    for (const [path, title] of directLinks) {
      await page.goto(path, { waitUntil: 'domcontentloaded' });
      await expect(page).toHaveURL((url) => url.pathname === path);
      await expect(page.getByRole('heading', { level: 1, name: title, exact: true })).toBeVisible();
    }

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
    const tour = page.getByRole('complementary', { name: 'Como usar a tela do PC' });
    await expect(tour).toContainText('Seu computador já está conectado');
    await tour.getByRole('button', { name: 'Próximo' }).click();
    await tour.getByRole('button', { name: 'Próximo' }).click();
    await expect(tour).toContainText('se o PC perguntar na tela dele, confirme lá');
    await tour.getByRole('button', { name: 'Entendi' }).click();
    expect(
      await page.evaluate(
        (account) => localStorage.getItem(`uniover.quick-tour.${account}.pc-screen`),
        guestId,
      ),
    ).not.toBeNull();

    await openPcScreen(page);
    expect(pc.sent('/rtc/offer').some((body) => body['parentSessionId'])).toBe(true);
  });

  test('mostra o tour na primeira visita, permite reabrir e oculta o botão ao expirar', async ({
    page,
  }) => {
    await page.goto('/pc/tela');
    const info = page.getByRole('button', { name: 'Como usar a tela do PC' });
    const tour = page.getByRole('complementary', { name: 'Como usar a tela do PC' });
    await expect(tour).toContainText('Seu computador já está conectado');
    await tour.getByRole('button', { name: 'Próximo' }).click();
    await expect(tour).toContainText('Em Gestos');
    await tour.getByRole('button', { name: 'Próximo' }).click();
    await expect(tour).toContainText('Cada conta e cada aparelho têm autorização própria');
    await tour.getByRole('button', { name: 'Entendi' }).click();
    await expect(info).toHaveAttribute('aria-expanded', 'false');

    await page.reload();
    await expect(info).toHaveAttribute('aria-expanded', 'false');
    await expect(tour).toHaveCount(0);
    await info.click();
    await expect(tour).toContainText('Seu computador já está conectado');

    await page.evaluate((account) => {
      const firstVisit = Date.now() - 31 * 24 * 60 * 60 * 1000;
      localStorage.setItem(`uniover.quick-tour.${account}.pc-screen`, String(firstVisit));
    }, OWNER_ID);
    pc.requests.length = 0;
    await page.reload();
    await expect.poll(screenOffered).toBe(true);
    await expect(page.locator('app-pc-screen-page.shown')).toBeVisible();
    await expect(info).toHaveCount(0);
    await expect(tour).toHaveCount(0);
  });

  test('mantém o Mouse como entrada quando o PC não oferece visualização', async ({ page }) => {
    pc.status = { ...pc.status, capabilities: ['pc.rtc.v1'] };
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

  test('a Tela explica a aprovação pendente e abre sozinha após a aprovação', async ({ page }) => {
    pc.rtcOfferFailure = { status: 403, kind: 'pc-device-pending' };
    pc.commandFailure = { status: 403, kind: 'pc-device-pending' };
    pc.failOnly = (request) => request.path === '/pointer';
    await page.goto('/pc/tela');
    await expect(page).toHaveURL(/\/pc\/tela$/);
    const openButton = page.getByRole('button', { name: 'Ver a tela' });
    const retry = page.getByRole('button', { name: 'Tentar de Novo' });
    const hint = page.getByText('Para ver a tela, aprove este aparelho no PC.');
    await expect(hint).toBeVisible();
    await expect(openButton).toBeDisabled();
    await retry.click();
    await expect.poll(() => pc.sent('/pointer').length).toBe(1);
    await expect(hint).toBeVisible();
    await expect(retry).toHaveCount(1);
    expect(pc.sent('/rtc/offer').some((body) => body['parentSessionId'])).toBe(false);

    pc.commandFailure = null;
    pc.rtcOfferFailure = null;
    await retry.click();
    await expect(hint).toHaveCount(0);
    await expect(retry).toHaveCount(0);
    await expect.poll(screenOffered).toBe(true);
  });

  for (const { name, kind, text, retry } of [
    {
      name: 'o aparelho ainda é desconhecido',
      kind: 'pc-device-unknown',
      text: 'O PC ainda não reconheceu este aparelho. Tente novamente.',
      retry: true,
    },
    {
      name: 'o aparelho foi recusado no PC',
      kind: 'pc-device-denied',
      text: 'O PC não permitiu este aparelho a ver a tela. Aguarde uma hora e tente novamente.',
      retry: false,
    },
    {
      name: 'o servidor recusou o acesso',
      kind: 'pc-direct-forbidden',
      text: 'O servidor não liberou a visualização da tela do PC para esta conta.',
      retry: false,
    },
  ]) {
    test(`explica a recusa do canal direto quando ${name}`, async ({ page }) => {
      pc.rtcOfferFailure = { status: 403, kind };
      await page.goto('/pc/tela');

      await expect(page.getByText(text, { exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Ver a tela' })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Tentar de Novo' })).toHaveCount(retry ? 1 : 0);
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
    {
      name: 'a recusa é de outro tipo',
      failure: { status: 409, kind: 'pc-direct-revoked' },
      text: 'Não foi possível mostrar a tela do PC.',
    },
  ];

  for (const refusal of refusals) {
    test(`mostra a mensagem certa quando ${refusal.name}`, async ({ page }) => {
      pc.screenOfferFailure = refusal.failure;
      await page.goto('/pc/tela');
      await expect(page.locator('.notice')).toContainText(refusal.text);
      await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeHidden();
      expect(screenOffered()).toBe(true);
      // After a failure the screen waits for the person: "Ver a tela" comes back.
      await expect(page.getByRole('button', { name: 'Ver a tela' })).toBeVisible();
    });
  }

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
    await expect(sheet.getByText('Dois toques')).toBeVisible();
    await expect(sheet.getByText('Zoom na imagem')).toBeVisible();
    // Each line of the sheet fades in after the one before: the contrast is the one of the sheet at rest.
    await settle(page);
    const axe = await new AxeBuilder({ page }).include('app-pc-screen-tips-sheet').analyze();
    expect(criticalViolations(axe.violations)).toEqual([]);
    await sheet.getByRole('button', { name: 'Fechar' }).click();
    await expect(sheet).toBeHidden();

    // No touchpad a folha troca para os gestos de touchpad.
    await page.getByRole('button', { name: 'Toque direto' }).click();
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
    const directTouch = page.getByRole('button', { name: 'Toque direto' });
    const scroll = page.getByRole('button', { name: 'Rolar' });

    // Monitor primário vem selecionado por padrão.
    await expect(monitor1).toHaveAttribute('aria-pressed', 'true');
    await expect(monitor2).toHaveAttribute('aria-pressed', 'false');
    await expect(directTouch).toBeVisible();
    await expect(scroll).toBeVisible();
    await expect(page.getByRole('button', { name: 'Parar' })).toHaveCount(0);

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

  test('reconecta a tela pelo menu sem sair da aba, no mesmo monitor', async ({ page }) => {
    await openPcScreen(page);
    await page.getByRole('button', { name: 'Monitor 2' }).click();
    const offers = () => pc.sent('/rtc/offer').filter((body) => body['parentSessionId']).length;
    const before = offers();

    await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Mais opções' })
      .getByRole('button', { name: 'Reconectar a tela' })
      .click();

    await expect.poll(offers).toBe(before + 1);
    await expect(page.locator('app-pc-screen-page .loading')).toBeVisible();
    await injectRtcScreenMonitors(page, TWO_MONITORS);
    await injectRtcScreenFrame(page, 640, 360, 1);
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Monitor 2' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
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
      const directTouch = page.getByRole('button', { name: 'Toque direto' });
      const scroll = page.getByRole('button', { name: 'Rolar' });

      // Inicia navegação por teclado na ferramenta de toque (acima da imagem).
      await directTouch.focus();
      await expect(directTouch).toBeFocused();

      // Tab avança para o botão de rolar.
      await page.keyboard.press('Tab');
      await expect(scroll).toBeFocused();

      // Tab avança para os pontos dos monitores, no canto da imagem.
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

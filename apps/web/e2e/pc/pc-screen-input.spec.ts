import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { PcMock, mockPcApi } from './pc-mock';
import { injectRtcScreenFrame, injectRtcScreenMonitors, installFakeRtc, rtcLog } from './rtc-fake';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

let identity: IdentityMock;
let pc: PcMock;

const TWO_MONITORS = [
  { id: 1, primary: true, width: 1920, height: 1080 },
  { id: 2, primary: false, width: 1280, height: 1024 },
];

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
  // O PC de mentira anuncia o toque na imagem no canal direto, como o agente com a tela ligada.
  await installFakeRtc(page, { caps: ['pc.tap.v1'] });
});

/** Abre a tela do PC com dois monitores e um quadro do principal (16:9, como o monitor). */
async function openPcScreen(page: Page): Promise<void> {
  // The screen opens by itself (no "Ver a tela" while nothing failed).
  await page.goto('/pc/tela');
  await injectRtcScreenMonitors(page, TWO_MONITORS);
  await injectRtcScreenFrame(page, 640, 360, 1);
  await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();
  await settle(page);
}

/** Os comandos que o PC de mentira recebeu pelo canal direto de entrada, de um tipo. */
async function commands(page: Page, type: string): Promise<Record<string, unknown>[]> {
  const log = await rtcLog(page);
  return (log?.input ?? [])
    .filter((message) => message['k'] === 'cmd' && message['t'] === type)
    .map((message) => (message['b'] ?? {}) as Record<string, unknown>);
}

/** O texto que chegou ao PC, pelo canal direto ou pela nuvem. */
async function typedText(page: Page): Promise<string> {
  const direct = (await commands(page, 'pc.text.v1')).map((body) => String(body['text']));
  const cloud = pc.sent('/text').map((body) => String(body['text']));
  return [...direct, ...cloud].join('');
}

/** The Teclado key of the bottom bar; on the screen the bar starts put away, so the arrow brings it back first. */
async function keyboardKey(page: Page) {
  const show = page.getByRole('button', { name: 'Mostrar as teclas' });
  if (await show.isVisible()) await show.click();
  return page.locator('app-pc-bottom-keys [data-key="keyboard"]');
}
/** Full screen is in the three-dots menu of the remote header. */
async function enterFullscreen(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Mais opções', exact: true }).click();
  await page
    .getByRole('dialog', { name: 'Mais opções' })
    .getByRole('button', { name: 'Tela cheia', exact: true })
    .click();
}
const exitButton = (page: Page) => page.getByRole('button', { name: 'Sair da tela cheia' });

/** A moldura que vai para a tela cheia ocupa a janela inteira. */
async function expectCoversViewport(page: Page): Promise<void> {
  const size = page.viewportSize()!;
  await expect
    .poll(async () => {
      const box = await page.locator('.shell').boundingBox();
      return (
        box && [Math.round(box.x), Math.round(box.y), Math.round(box.width), Math.round(box.height)]
      );
    })
    .toEqual([0, 0, size.width, size.height]);
}

test.describe('tela do PC: digitar e tela cheia', () => {
  test('a tecla Teclado abre o teclado do aparelho e o texto vai ao PC na hora', async ({
    page,
  }) => {
    await openPcScreen(page);
    const key = await keyboardKey(page);
    await key.click();
    const field = page.getByLabel('Digitar no PC');
    await expect(field).toBeFocused();

    await page.keyboard.type('xqz7');
    await expect.poll(() => typedText(page)).toBe('xqz7');
    // O campo não mostra o que se digitou e a página não o repete.
    await expect(page.locator('app-pc-screen-page')).not.toContainText('xqz7');
    const stored = await page.evaluate(() =>
      [localStorage, sessionStorage].flatMap((area) =>
        Array.from({ length: area.length }, (_, index) => area.getItem(area.key(index)!) ?? ''),
      ),
    );
    expect(stored.some((value) => value.includes('xqz7'))).toBe(false);

    // Com o teclado aberto as teclas de baixo dão o lugar; o aparelho o fecha e elas voltam como estavam.
    await expect(key).toBeHidden();
    await field.blur();
    await expect(key).toBeVisible();
    await expect(field).not.toBeFocused();
  });

  test('entra e sai da tela cheia sem reabrir a tela nem perder o monitor escolhido', async ({
    page,
  }) => {
    await openPcScreen(page);
    const monitor2 = page.getByRole('button', { name: 'Monitor 2' });
    await monitor2.click();
    await expect(monitor2).toHaveAttribute('aria-pressed', 'true');
    const offers = pc.sent('/rtc/offer').length;
    const connections = (await rtcLog(page))!.connections;

    await enterFullscreen(page);
    await expect(exitButton(page)).toHaveAttribute('aria-pressed', 'true');
    await expectCoversViewport(page);
    await expect(monitor2).toHaveAttribute('aria-pressed', 'true');

    await exitButton(page).click();
    await expect(exitButton(page)).toHaveCount(0);
    await expect(page.locator('.shell')).not.toHaveClass(/full/);
    await expect(monitor2).toHaveAttribute('aria-pressed', 'true');
    expect(pc.sent('/rtc/offer').length).toBe(offers);
    expect((await rtcLog(page))!.connections).toBe(connections);
  });

  test('with the phone sideways, a portrait monitor fits the window with all four corners visible', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 800 });
    await page.goto('/pc/tela');
    await injectRtcScreenMonitors(page, [{ id: 1, primary: true, width: 1080, height: 1920 }]);
    await injectRtcScreenFrame(page, 360, 640, 1);
    await expect(page.locator('canvas[aria-label="Tela do PC"]')).toBeVisible();

    await page.setViewportSize({ width: 800, height: 390 });
    await expect(page.locator('app-pc-page')).toHaveClass(/landscape/);
    await settle(page);
    const box = (await page.locator('.stage').boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(800);
    expect(box.y + box.height).toBeLessThanOrEqual(390);
    // The stage keeps the image's shape, so a tap maps to the same point of the PC screen.
    expect(Math.abs(box.width / box.height - 9 / 16)).toBeLessThan(0.02);
  });

  test('in full screen before the first frame, the loading light fills the frame width', async ({
    page,
  }) => {
    await page.goto('/pc/tela');
    await injectRtcScreenMonitors(page, TWO_MONITORS);
    const loading = page.locator('app-pc-screen-page .loading');
    await expect(loading).toBeVisible();
    await enterFullscreen(page);
    await expectCoversViewport(page);

    // A tall phone: the width is the limit, so the light spans it (minus the frame padding) in the 16:9 shape. The light
    // never stops turning, so the size is polled instead of waiting for the animations to settle.
    const width = page.viewportSize()!.width;
    await expect
      .poll(async () => (await loading.boundingBox())?.width ?? 0)
      .toBeGreaterThan(width * 0.85);
    const box = (await loading.boundingBox())!;
    expect(Math.abs(box.width / box.height - 16 / 9)).toBeLessThan(0.02);
  });

  test('em tela cheia o toque no meio da imagem cai no meio da tela do PC', async ({ page }) => {
    await openPcScreen(page);
    await enterFullscreen(page);
    await expectCoversViewport(page);
    await settle(page);

    const stage = page.locator('.stage');
    const box = (await stage.boundingBox())!;
    // O palco segue a proporção da imagem: sem faixas vazias que deslocariam o toque.
    expect(Math.abs(box.width / box.height - 16 / 9)).toBeLessThan(0.02);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await expect.poll(async () => (await commands(page, 'pc.tap.v1')).length).toBe(1);
    const [tap] = await commands(page, 'pc.tap.v1');
    expect(tap).toMatchObject({ m: 1, button: 'LEFT', action: 'CLICK' });
    expect(Math.abs(Number(tap['u']) - 32768)).toBeLessThan(700);
    expect(Math.abs(Number(tap['v']) - 32768)).toBeLessThan(700);
  });

  test('sem a Fullscreen API (como no iPhone) a tela cheia cobre a página pelo CSS', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      delete (Element.prototype as { requestFullscreen?: unknown }).requestFullscreen;
      delete (Element.prototype as { webkitRequestFullscreen?: unknown }).webkitRequestFullscreen;
    });
    await openPcScreen(page);
    await enterFullscreen(page);
    await expect(page.locator('.shell')).toHaveClass(/pseudo/);
    await expectCoversViewport(page);
    // A troca Mouse ou Tela do módulo fica por baixo.
    const covered = await page.evaluate(() => {
      const nav = document.querySelector('nav[aria-label="Mouse ou tela"]');
      if (!nav) return false;
      const rect = nav.getBoundingClientRect();
      const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
      return !nav.contains(hit);
    });
    expect(covered).toBe(true);

    await page.keyboard.press('Escape');
    await expect(exitButton(page)).toHaveCount(0);
    await expect(page.locator('.shell')).not.toHaveClass(/pseudo/);
  });

  test('um navegador que aceita o pedido de tela cheia e não entra ainda mostra a imagem na janela toda', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(Element.prototype, 'requestFullscreen', {
        value: () => undefined,
        configurable: true,
      });
    });
    await openPcScreen(page);
    await enterFullscreen(page);
    await expect(exitButton(page)).toHaveAttribute('aria-pressed', 'true');
    await expectCoversViewport(page);
    const canvas = (await page.locator('canvas[aria-label="Tela do PC"]').boundingBox())!;
    expect(canvas.width).toBeGreaterThan(100);
    expect(canvas.height).toBeGreaterThan(50);
    // O navegador não entrou em tela cheia, então não fica com o Esc: ele é da página, que fecha a cobertura.
    await page.keyboard.press('Escape');
    await expect(exitButton(page)).toHaveCount(0);
    await expect(page.locator('.shell')).not.toHaveClass(/full/);
  });
});

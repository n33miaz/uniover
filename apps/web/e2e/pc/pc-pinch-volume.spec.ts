import type { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { mockTvApi, installFakeEventSource } from '../tv/tv-mock';
import { openPc } from './pc-open';
import { PcMock, READY, mockPcApi } from './pc-mock';

// A API é simulada pelas rotas do Playwright, que não enxergam o que passa pelo service worker.
test.use({ serviceWorkers: 'block' });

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

/** Um toque curto e parado do mouse (os eventos de ponteiro são os mesmos do dedo). */
async function tap(page: Page, x: number, y: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.up();
}

async function padCenter(page: Page) {
  const box = (await page.locator('.pad').boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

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

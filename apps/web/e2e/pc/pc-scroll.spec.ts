import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, test } from '../fixtures';
import { afterFrames } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { trackPosts } from './in-flight';
import { FingerStep, fingers, padCenter, tap } from './pc-fingers';
import { openPc } from './pc-open';
import { PcMock, mockPcApi } from './pc-mock';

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

test.describe('Gestos', () => {
  const clicks = () => pc.sent('/click');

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
});

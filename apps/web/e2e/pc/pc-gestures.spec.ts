import { expect, test } from '../fixtures';
import { fingers, padCenter, tap } from './pc-fingers';
import { PcMock } from './pc-mock';
import { openPc, status } from './pc-open';
import { mockPcHouse } from './pc-page';

test.use({ serviceWorkers: 'block' });

let pc: PcMock;

test.beforeEach(async ({ context, page }) => {
  pc = await mockPcHouse(context, page);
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

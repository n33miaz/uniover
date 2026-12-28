import { join } from 'node:path';
import { Page } from '@playwright/test';
import { IdentityMock, mockIdentityApi } from '../auth/identity-mock';
import { expect, screenshot, test } from '../fixtures';
import { settle } from '../screens/screen-helpers';
import { installFakeEventSource, mockTvApi } from '../tv/tv-mock';
import { FingerStep, fingers, padCenter } from './pc-fingers';
import { openPc } from './pc-open';
import { PcMock, mockPcApi } from './pc-mock';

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

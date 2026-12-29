import { Page } from '@playwright/test';

/** O centro da superfície do mouse. */
export async function padCenter(page: Page) {
  const box = (await page.locator('.pad').boundingBox())!;
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** Um toque curto e parado do mouse (os eventos de ponteiro são os mesmos do dedo). */
export async function tap(page: Page, x: number, y: number) {
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.up();
}

/** Um passo de dedo sintético: `down`, `move` ou `up` do dedo `id`, na posição dada, depois de `wait` ms. */
export interface FingerStep {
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
export async function fingers(page: Page, steps: readonly FingerStep[]) {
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

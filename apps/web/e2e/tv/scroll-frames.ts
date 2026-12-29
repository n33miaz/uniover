import { Locator } from '@playwright/test';

export interface ScrollFrames {
  worst: number;
  steps: number;
  total: number;
}

/**
 * Rola `scroller` até o fim, um passo por quadro, e mede o maior intervalo entre dois quadros seguidos. O relógio só
 * começa depois de dois quadros pintados: o que sobrou da abertura da lista (layout, pintura e imagens) não é rolagem.
 */
export function scrollFrames(scroller: Locator): Promise<ScrollFrames> {
  return scroller.evaluate(async (body) => {
    const frame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    await frame();
    await frame();
    const gaps: number[] = [];
    let last = performance.now();
    const started = last;
    while (body.scrollTop + body.clientHeight < body.scrollHeight - 1) {
      body.scrollTop += 360;
      await frame();
      const now = performance.now();
      gaps.push(now - last);
      last = now;
    }
    return {
      worst: Math.max(0, ...gaps),
      steps: gaps.length,
      total: performance.now() - started,
    };
  });
}

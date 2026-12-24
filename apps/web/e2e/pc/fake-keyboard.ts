import type { Page } from '@playwright/test';

/**
 * Um `visualViewport` falso (o Playwright não abre teclado). No iPhone a janela não encolhe: o teclado cobre a parte de baixo
 * e o Safari ainda rola a área visível para mostrar o campo focado (`offsetTop`). No Android a página encolhe sozinha
 * (`interactive-widget=resizes-content`): a área visível é a janela inteira, já menor.
 */
export async function installFakeKeyboard(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let covered = 0;
    let offset = 0;
    const target = new EventTarget();
    Object.defineProperties(target, {
      height: { get: () => window.innerHeight - covered },
      offsetTop: { get: () => offset },
      width: { get: () => window.innerWidth },
    });
    Object.defineProperty(window, 'visualViewport', { value: target, configurable: true });
    // Como no iPhone: primeiro a área visível encolhe (o teclado sobe) e só depois o Safari a rola até o campo.
    (window as unknown as Record<string, unknown>)['__keyboard'] = (px: number, top: number) => {
      covered = px;
      offset = 0;
      target.dispatchEvent(new Event('resize'));
      offset = top;
      target.dispatchEvent(new Event('scroll'));
    };
  });
}

/** Raises the fake keyboard over the last `covered` pixels of the window (0 puts it away). */
export async function coverWindow(page: Page, covered: number): Promise<void> {
  await page.evaluate(
    (px) => (window as never as { __keyboard(px: number, top: number): void }).__keyboard(px, 0),
    covered,
  );
}

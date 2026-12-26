import AxeBuilder from '@axe-core/playwright';
import { Locator, Page } from '@playwright/test';
import { expect } from '../fixtures';

/** Espera as animações com fim que existem agora e diz quais eram. As que nunca terminam ficam de fora. */
const finishAnimations = (page: Page) =>
  page.evaluate(async () => {
    const moving = document
      .getAnimations()
      .filter(
        (a) => a.playState !== 'finished' && a.effect?.getComputedTiming().iterations !== Infinity,
      );
    await Promise.all(moving.map((a) => a.finished.catch(() => undefined)));
    return moving.map((a) =>
      a instanceof CSSAnimation
        ? a.animationName
        : a instanceof CSSTransition
          ? a.transitionProperty
          : a.id,
    );
  });

/** Quanto tempo `settle` aceita que animações com fim continuem começando, em milissegundos. */
const SETTLE_LIMIT = 10_000;

/**
 * Espera a tela parar, para o print e o axe: termina o que já se mexe, deixa a página desenhar e repete
 * até não achar animação com fim. Assim entra na espera também a que só começa depois do desenho ou do fim de outra.
 */
export async function settle(page: Page) {
  const limit = Date.now() + SETTLE_LIMIT;
  await finishAnimations(page);
  for (;;) {
    await afterFrames(page);
    const names = await finishAnimations(page);
    if (names.length === 0) return;
    if (Date.now() > limit) {
      throw new Error(
        `a tela não parou em ${SETTLE_LIMIT / 1000} s: ainda começam animações (${names.join(', ')})`,
      );
    }
  }
}

/**
 * Deixa passar `frames` quadros de pintura: o que o navegador ia redesenhar por causa do último evento (um foco que
 * se perde, um aviso que some e empurra o botão) já aconteceu. Espera por evento, não por tempo.
 */
export async function afterFrames(page: Page, frames = 2) {
  await page.evaluate(async (count) => {
    for (let frame = 0; frame < count; frame++) {
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }
  }, frames);
}

/** Os itens de uma fileira flexível cabem lado a lado? Depende da letra do sistema: mede a fileira sem quebra e a devolve. */
export const fitsOneRow = (row: Locator) =>
  row.evaluate((element: HTMLElement) => {
    const room = element.getBoundingClientRect().width;
    const before = element.style.cssText;
    element.style.flexWrap = 'nowrap';
    element.style.width = 'max-content';
    const needed = element.getBoundingClientRect().width;
    element.style.cssText = before;
    return needed <= room;
  });

/** Falha com qualquer violação do axe (inclusive leve e moderada), não só as graves. */
export async function expectNoA11yViolations(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(
    violations.map(
      (v) => `${v.impact} ${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(' | ')}`,
    ),
  ).toEqual([]);
}

/** Alvos de toque com menos de 44 px (interruptores e opções ganham a área do rótulo ou da linha). */
export async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const selector = 'a[href], button, input, select, textarea, [role="switch"], [role="radio"]';
    for (const element of Array.from(document.querySelectorAll<HTMLElement>(selector))) {
      const style = getComputedStyle(element);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      let box = element.getBoundingClientRect();
      if (
        element instanceof HTMLInputElement &&
        (element.type === 'checkbox' || element.type === 'radio')
      ) {
        const host = element.closest('label, li');
        if (host) box = host.getBoundingClientRect();
      }
      if (box.width === 0 || box.height === 0) continue;
      if (Math.min(box.width, box.height) < 43.5) {
        const label = element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '';
        found.push(
          `${element.tagName.toLowerCase()} "${label.slice(0, 30)}" ${Math.round(box.width)}x${Math.round(box.height)}`,
        );
      }
    }
    return found;
  });
}

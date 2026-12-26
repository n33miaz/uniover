import { type Injector, afterNextRender } from '@angular/core';

/** Quanto a linha leva até o lugar novo: o `--dur-base` e o `--ease-out` da folha de estilos. */
const GLIDE: KeyframeAnimationOptions = {
  duration: 200,
  easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)',
};

/**
 * As linhas de uma lista que mudarem de lugar no próximo desenho deslizam até o novo; quem pediu menos movimento vê a
 * troca seca. Quem chama ainda está com as linhas no lugar antigo, e cada linha diz quem é no atributo `data-<key>`.
 */
export function glideRows(host: HTMLElement, key: string, injector: Injector): void {
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== false) return;
  const before = new Map(rowTops(host, key).map(([row, top]) => [row.dataset[key], top]));
  if (before.size === 0) return;
  afterNextRender(
    () => {
      for (const [row, top] of rowTops(host, key)) {
        const from = before.get(row.dataset[key]);
        if (from === undefined || Math.abs(from - top) < 1) continue;
        row.animate([{ transform: `translateY(${from - top}px)` }, { transform: 'none' }], GLIDE);
      }
    },
    { injector },
  );
}

/** Cada linha e a altura dela dentro da lista, para a rolagem não contar como mudança de lugar. */
function rowTops(host: HTMLElement, key: string): [HTMLElement, number][] {
  const origin = host.getBoundingClientRect().top;
  return [...host.querySelectorAll<HTMLElement>(`[data-${key}]`)].map((row) => [
    row,
    row.getBoundingClientRect().top - origin,
  ]);
}

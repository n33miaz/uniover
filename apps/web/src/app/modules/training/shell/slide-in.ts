/**
 * O que acabou de mudar entra deslizando de `offset` pixels (para baixo se positivo), nos valores de `--dur-base` e
 * `--ease-out`. Quem pediu menos movimento vê só o valor novo.
 */
export function slideIn(element: HTMLElement, offset: number, axis: 'X' | 'Y' = 'Y'): void {
  if (globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  element.animate?.(
    [
      { opacity: 0.65, transform: `translate${axis}(${offset}px)` },
      { opacity: 1, transform: `translate${axis}(0)` },
    ],
    { duration: 200, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' },
  );
}

import { InjectionToken, Injector, afterNextRender, inject } from '@angular/core';

/** Por quanto tempo se espera a tela desenhar antes de seguir mesmo assim (aba sem desenho, teste sem ciclo). */
export const PAINT_FALLBACK_MS = 250;

/**
 * Responde depois que a tela desenhou o que acabou de mudar. O texto que avisa o que vai aparecer na TV precisa estar à
 * vista antes de qualquer pedido que faça a TV mostrá-lo. Sem desenho nenhum (aba oculta), segue após um prazo curto; o
 * temporizador não fica de pé depois da resposta.
 */
export function afterPaint(injector: Injector): Promise<void> {
  return new Promise<void>((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(done, PAINT_FALLBACK_MS);
    afterNextRender(done, { injector });
  });
}

/**
 * Quem espera a tela desenhar (o texto do que vai aparecer na TV) antes de abrir o aval do celular. Fica num token para
 * que os testes de quem não tem tela possam seguir sem esperar.
 */
export const WAIT_FOR_PAINT = new InjectionToken<() => Promise<void>>('WAIT_FOR_PAINT', {
  providedIn: 'root',
  factory: () => {
    const injector = inject(Injector);
    return () => afterPaint(injector);
  },
});
